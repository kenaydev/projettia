/**
 * @jest-environment node
 */
import { createServer } from 'http';
import { generateKeyPairSync, createSign } from 'crypto';
import { io as connect } from 'socket.io-client';
import prisma from '../../../lib/prisma.js';
import { configureSocketServer } from '../socket.js';

jest.mock('../../../lib/prisma.js', () => ({
    __esModule: true,
    default: {
        project: { findFirst: jest.fn() },
        message: { create: jest.fn(), findUnique: jest.fn() },
    },
}));

// Tokens firmados de verdad: la verificación de Clerk no está simulada
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function tokenFor(sub, { privateKey = keys.privateKey, expiresIn = 60, iss = 'https://test.clerk.accounts.dev' } = {}) {
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'test' })}.${b64({
        sub, iss, iat: now - 120, nbf: now - 120, exp: now + expiresIn,
    })}`;
    return `${body}.${createSign('RSA-SHA256').update(body).sign(privateKey, 'base64url')}`;
}

const MEMBERS = { p1: ['ana', 'beto'] };

let httpServer, io, url, clients, previousKey;

beforeAll((done) => {
    previousKey = process.env.CLERK_JWT_KEY;
    process.env.CLERK_JWT_KEY = keys.publicKey.export({ type: 'spki', format: 'pem' });
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    httpServer = createServer();
    io = configureSocketServer(httpServer);
    httpServer.listen(0, '127.0.0.1', () => {
        url = `http://127.0.0.1:${httpServer.address().port}`;
        done();
    });
});

afterAll(async () => {
    await io.close();
    if (previousKey === undefined) delete process.env.CLERK_JWT_KEY;
    else process.env.CLERK_JWT_KEY = previousKey;
    jest.restoreAllMocks();
});

beforeEach(() => {
    clients = [];
    prisma.project.findFirst.mockImplementation(async ({ where }) =>
        MEMBERS[where.id]?.includes(where.OR[0].ownerId) ? { id: where.id } : null);
    prisma.message.create.mockImplementation(async ({ data }) => ({ id: 'm1', ...data }));
});

afterEach(() => clients.forEach((client) => client.disconnect()));

function open(auth) {
    const client = connect(url, { auth, transports: ['websocket'], reconnection: false, forceNew: true });
    clients.push(client);
    return client;
}

const once = (client, event) => new Promise((resolve) => client.once(event, resolve));

async function joined(userId, projectId = 'p1') {
    const client = open({ token: tokenFor(userId) });
    await once(client, 'connect');
    client.emit('joinProject', projectId);
    while (!io.sockets.adapter.rooms.get(`project:${projectId}`)?.has(client.id)) {
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return client;
}

describe('chat socket: conexión', () => {
    it.each([
        ['sin token', () => ({})],
        ['con un token inventado', () => ({ token: 'ana' })],
        ['con un token firmado por otro', () => ({ token: tokenFor('ana', { privateKey: otherKeys.privateKey }) })],
        ['con un token caducado', () => ({ token: tokenFor('ana', { expiresIn: -60 }) })],
        ['con un emisor ajeno', () => ({ token: tokenFor('ana', { iss: 'https://evil.example' }) })],
    ])('rechaza a un cliente %s', async (_, auth) => {
        const error = await once(open(auth()), 'connect_error');
        expect(error.message).toBe('Unauthorized');
    });
});

describe('chat socket: mensajes', () => {
    it('firma el mensaje con el usuario de la sesión aunque se envíe otro userId', async () => {
        const ana = await joined('ana');
        const beto = await joined('beto');
        const received = once(beto, 'newMessage');
        ana.emit('message', { projectId: 'p1', message: { content: ' hola ', userId: 'beto' } });

        expect(await received).toMatchObject({ content: 'hola', userId: 'ana', projectId: 'p1' });
        expect(prisma.message.create.mock.calls[0][0].data).toEqual({ content: 'hola', userId: 'ana', projectId: 'p1' });
    });

    it('no deja entrar ni escribir a quien no pertenece al proyecto', async () => {
        const intruso = open({ token: tokenFor('intruso') });
        await once(intruso, 'connect');

        intruso.emit('joinProject', 'p1');
        expect((await once(intruso, 'error')).message).toMatch(/Not authorized/);
        intruso.emit('message', { projectId: 'p1', message: { content: 'hola', userId: 'ana' } });
        expect((await once(intruso, 'error')).message).toMatch(/Not authorized/);

        expect(io.sockets.adapter.rooms.get('project:p1')?.has(intruso.id)).toBeFalsy();
        expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('sigue en pie ante datos mal formados', async () => {
        const ana = await joined('ana');
        ana.emit('messageEdited');
        ana.emit('message');
        expect((await once(ana, 'error')).message).toBe('Message content is required');
        ana.emit('message', { projectId: { not: '' }, message: { content: 'hola' } });
        expect((await once(ana, 'error')).message).toMatch(/Not authorized/);
    });
});

describe('chat socket: ediciones', () => {
    it('difunde el texto guardado, no el que manda el cliente', async () => {
        prisma.message.findUnique.mockResolvedValue({ id: 'm1', content: 'real', userId: 'ana', projectId: 'p1' });
        const ana = await joined('ana');
        const beto = await joined('beto');
        const received = once(beto, 'messageEdited');
        ana.emit('messageEdited', { projectId: 'p1', message: { id: 'm1', content: 'falso', userId: 'beto' } });
        expect((await received).content).toBe('real');
    });

    it('ignora la edición de un mensaje de otra persona', async () => {
        prisma.message.findUnique.mockResolvedValue({ id: 'm2', content: 'de beto', userId: 'beto', projectId: 'p1' });
        const ana = await joined('ana');
        const beto = await joined('beto');
        const edited = jest.fn();
        beto.on('messageEdited', edited);
        ana.emit('messageEdited', { projectId: 'p1', message: { id: 'm2', content: 'falso' } });
        // El mensaje posterior llega después de que se haya descartado la edición
        const next = once(beto, 'newMessage');
        await new Promise((resolve) => setTimeout(resolve, 50));
        ana.emit('message', { projectId: 'p1', message: { content: 'hola' } });
        await next;
        expect(prisma.message.findUnique).toHaveBeenCalled();
        expect(edited).not.toHaveBeenCalled();
    });
});
