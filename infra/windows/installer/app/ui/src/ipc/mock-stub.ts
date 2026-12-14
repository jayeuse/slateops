// Production stub for the mock host. In production builds vite aliases
// ./mock to this file, so no scenario fixture can ship in the exe.
export class MockTransport {
  constructor(..._args: unknown[]) {
    throw new Error("The mock host is not available in production.");
  }

  onMessage(..._args: unknown[]): () => void {
    throw new Error("The mock host is not available in production.");
  }

  postMessage(..._args: unknown[]): void {
    throw new Error("The mock host is not available in production.");
  }

  dispose(): void {
    throw new Error("The mock host is not available in production.");
  }
}
