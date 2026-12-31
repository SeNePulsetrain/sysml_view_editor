export class DrawingError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Only a conflict from the conditional commit itself proves the write was refused.
export class BranchBusyError extends DrawingError {
  constructor() {
    super(
      409,
      'Another save is in progress on this Flexo branch. Reopen it before reviewing your changes.',
    );
  }
}
