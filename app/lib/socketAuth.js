import { verifyToken } from '@clerk/backend';

// Mismo criterio de emisor que aplica @clerk/nextjs en las rutas HTTP
const isClerkIssuer = (iss) =>
    typeof iss === 'string' &&
    (iss.startsWith('https://clerk.') || iss.includes('.clerk.accounts'));

// Devuelve el id del usuario dueño del token de sesión; lanza si no es válido
export async function getUserIdFromToken(token) {
    if (typeof token !== 'string' || !token) {
        throw new Error('Missing session token');
    }

    const claims = await verifyToken(token, {
        secretKey: process.env.CLERK_SECRET_KEY,
        jwtKey: process.env.CLERK_JWT_KEY,
        issuer: isClerkIssuer,
    });

    if (!claims?.sub) {
        throw new Error('Session token has no user');
    }
    return claims.sub;
}
