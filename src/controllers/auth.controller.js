import { loginAdmin } from '../services/auth.service.js';
import { hashIp } from '../utils/hashIp.js';

export const postLoginAdmin = async (req, res) => {
  res.json(await loginAdmin(req.body?.password, hashIp(req.ip)));
};
