// The parts of proving that are the same whoever runs it.
//
// Both provers run the same Rust over the same sub-proofs, so the error for
// a proof the person abandoned belongs to neither of them in particular.
// How the work is started, watched and stopped is what differs, and that
// stays with each client.

/** The proof was abandoned by the person. */
export class ProofCancelledError extends Error {
  constructor() {
    super('The proof was cancelled.');
    this.name = 'ProofCancelledError';
  }
}
