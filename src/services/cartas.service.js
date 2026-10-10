import { readFile } from 'node:fs/promises';
import { AppError } from '../utils/AppError.js';

const archivo = new URL('../data/cartas.json', import.meta.url);

const leerCartas = async () => JSON.parse(await readFile(archivo, 'utf8'));

// filtros opcionales: ?rareza=Epica&tipo=Tropa
export const listarCartas = async ({ rareza, tipo } = {}) => {
  const cartas = await leerCartas();
  return cartas.filter(
    (c) =>
      (!rareza || c.rareza.toLowerCase() === rareza.toLowerCase()) &&
      (!tipo || c.tipo.toLowerCase() === tipo.toLowerCase()),
  );
};

export const obtenerCarta = async (id) => {
  const carta = (await leerCartas()).find((c) => c.id === Number(id));
  if (!carta) throw new AppError('Carta no encontrada', 404);
  return carta;
};
