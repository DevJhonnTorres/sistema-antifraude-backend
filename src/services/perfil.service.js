import { readFile } from 'node:fs/promises';

const archivo = new URL('../data/perfil.json', import.meta.url);

export const obtenerPerfil = async () => JSON.parse(await readFile(archivo, 'utf8'));
