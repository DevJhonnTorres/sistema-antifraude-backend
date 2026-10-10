// error con codigo HTTP para que el errorHandler responda con el status correcto
export class AppError extends Error {
  constructor(message, statusCode = 500) {
    super(message);
    this.statusCode = statusCode;
  }
}
