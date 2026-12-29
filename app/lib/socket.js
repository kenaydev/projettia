import { Server } from 'socket.io';
import prisma from '../../lib/prisma.js';
import { getUserIdFromToken } from './socketAuth.js';

const messageUser = {
    user: {
        select: {
            id: true,
            name: true,
            email: true
        }
    }
};

// Mismo criterio que la API: dueño del proyecto o miembro
async function canAccessProject(userId, projectId) {
    if (typeof projectId !== 'string' || !projectId) return false;
    const project = await prisma.project.findFirst({
        where: {
            id: projectId,
            OR: [{ ownerId: userId }, { members: { some: { userId } } }]
        },
        select: { id: true }
    });
    return !!project;
}

export function configureSocketServer(server) {
    const io = new Server(server, {
        path: '/socket.io',
        serveClient: false,
        pingInterval: 10000,
        pingTimeout: 5000,
        cookie: false,
        cors: {
            origin: "*",
            methods: ["GET", "POST"],
            credentials: true,
            allowedHeaders: ["*"]
        },
        transports: ['websocket', 'polling'],
        allowEIO3: true
    });

    // Mapa para mantener registro de qué usuario está en qué proyecto
    const userProjectMap = new Map();

    // La identidad sale siempre del token de sesión verificado, nunca de los
    // datos que envía el cliente en cada evento
    io.use(async (socket, next) => {
        try {
            socket.data.userId = await getUserIdFromToken(socket.handshake.auth?.token);
            next();
        } catch (error) {
            console.warn('Conexión de chat rechazada:', error.message);
            next(new Error('Unauthorized'));
        }
    });

    io.on('connection', (socket) => {
        const { userId } = socket.data;
        console.log(`Cliente conectado: ${socket.id}`);

        socket.on('error', (error) => {
            console.error('Socket error:', error);
        });

        socket.on('joinProject', async (projectId) => {
            try {
                if (!(await canAccessProject(userId, projectId))) {
                    socket.emit('error', { message: 'Not authorized to access this project' });
                    return;
                }
                socket.join(`project:${projectId}`);
                userProjectMap.set(socket.id, projectId);
                console.log(`Cliente ${socket.id} se unió al proyecto ${projectId}`);
            } catch (error) {
                console.error('Error joining project:', error);
                socket.emit('error', { message: 'Error joining project' });
            }
        });

        socket.on('message', async (payload) => {
            try {
                const projectId = payload?.projectId;
                const content = payload?.message?.content;
                if (typeof content !== 'string' || !content.trim()) {
                    socket.emit('error', { message: 'Message content is required' });
                    return;
                }
                if (!(await canAccessProject(userId, projectId))) {
                    socket.emit('error', { message: 'Not authorized to send messages in this project' });
                    return;
                }

                const newMessage = await prisma.message.create({
                    data: { content: content.trim(), userId, projectId },
                    include: messageUser
                });

                io.to(`project:${projectId}`).emit('newMessage', newMessage);
            } catch (error) {
                console.error('Error creating message:', error);
                socket.emit('error', { message: 'Error creating message' });
            }
        });

        // Re-difundir a la sala un mensaje ya editado por la API. Se difunde lo que
        // hay en la base de datos, no lo que manda el cliente.
        socket.on('messageEdited', async (payload) => {
            try {
                const projectId = payload?.projectId;
                const messageId = payload?.message?.id;
                if (typeof messageId !== 'string' || !(await canAccessProject(userId, projectId))) return;

                const message = await prisma.message.findUnique({
                    where: { id: messageId },
                    include: messageUser
                });
                if (!message || message.userId !== userId || message.projectId !== projectId) return;

                io.to(`project:${projectId}`).emit('messageEdited', message);
            } catch (error) {
                console.error('Error broadcasting edited message:', error);
            }
        });

        socket.on('disconnect', () => {
            const projectId = userProjectMap.get(socket.id);
            if (projectId) {
                userProjectMap.delete(socket.id);
                console.log(`Cliente ${socket.id} se desconectó del proyecto ${projectId}`);
            }
        });
    });

    return io;
}
