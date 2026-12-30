/**
 * @jest-environment node
 */
import { auth } from '@clerk/nextjs';
import prisma from '../../lib/prisma';
import { GET, POST } from '../projects/[id]/members/route';

jest.mock('@clerk/nextjs', () => ({ auth: jest.fn() }));
jest.mock('../../lib/prisma', () => ({
    __esModule: true,
    default: {
        project: { findUnique: jest.fn() },
        user: { findUnique: jest.fn() },
        projectUser: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn() },
    },
}));

const ROLES = { admin: 'ADMIN', miembro: 'USER' };
const context = { params: { id: 'p1' } };
const add = (email) =>
    POST(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ email }) }), context);
const signInAs = (userId) => auth.mockReturnValue({ userId });

beforeEach(() => {
    prisma.project.findUnique.mockImplementation(async ({ where }) =>
        where.id === 'p1' ? { id: 'p1', ownerId: 'dueno' } : null);
    prisma.user.findUnique.mockImplementation(async ({ where }) => ({ id: where.email.split('@')[0] }));
    prisma.projectUser.findUnique.mockImplementation(async ({ where }) => {
        const { userId } = where.userId_projectId;
        return ROLES[userId] ? { userId, role: ROLES[userId] } : null;
    });
    prisma.projectUser.findMany.mockResolvedValue([{ userId: 'miembro' }]);
    prisma.projectUser.create.mockImplementation(async ({ data }) => data);
});

describe('POST /members', () => {
    it.each([
        ['sin sesión', null, 401],
        ['ajeno que intenta añadirse a sí mismo', 'intruso', 403],
        ['miembro sin rol de administrador', 'miembro', 403],
    ])('rechaza a un usuario %s', async (_, userId, status) => {
        signInAs(userId);
        expect((await add('intruso@example.com')).status).toBe(status);
        expect(prisma.projectUser.create).not.toHaveBeenCalled();
    });

    it.each(['dueno', 'admin'])('permite añadir miembros a: %s', async (userId) => {
        signInAs(userId);
        const response = await add('nuevo@example.com');
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ userId: 'nuevo', projectId: 'p1', role: 'USER' });
    });

    it('responde 404 si el proyecto no existe', async () => {
        signInAs('intruso');
        const response = await POST(new Request('http://localhost', { method: 'POST', body: '{}' }), { params: { id: 'otro' } });
        expect(response.status).toBe(404);
    });
});

describe('GET /members', () => {
    it.each([[null, 401], ['intruso', 403], ['miembro', 200], ['dueno', 200]])('para %s responde %i', async (userId, status) => {
        signInAs(userId);
        expect((await GET(new Request('http://localhost'), context)).status).toBe(status);
        if (status !== 200) expect(prisma.projectUser.findMany).not.toHaveBeenCalled();
    });
});
