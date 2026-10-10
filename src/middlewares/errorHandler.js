export const errorHandler = (err, _req, res, _next) => {
  const status = err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 && !err.statusCode ? 'Error interno del servidor' : err.message });
};
