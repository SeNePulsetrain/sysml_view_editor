export class DrawingError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
