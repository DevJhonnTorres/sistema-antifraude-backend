import { createClient } from '@supabase/supabase-js';
import { env } from './env.js';
import { AppError } from '../utils/AppError.js';

let cliente = null;

// crea el cliente la primera vez que se usa, asi la API arranca aunque falte configurar Supabase
export const getSupabase = () => {
  if (!env.supabaseUrl || !env.supabaseKey) {
    throw new AppError('Falta configurar SUPABASE_URL y SUPABASE_SERVICE_KEY', 500);
  }
  cliente ??= createClient(env.supabaseUrl, env.supabaseKey, { auth: { persistSession: false } });
  return cliente;
};
