import { createHash } from 'node:crypto';
import { env } from '../config/env.js';

// guardamos un hash de la IP en vez de la IP real
export const hashIp = (ip) => createHash('sha256').update(`${env.hashSalt}:${ip}`).digest('hex');
