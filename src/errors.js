// A problem the user can understand and fix. Its message is shown to them.
// Any other error is logged, and the user only sees that something went wrong.
export class ChatError extends Error {
  constructor(message, code = 'invalid') {
    super(message);
    this.code = code;
  }
}
