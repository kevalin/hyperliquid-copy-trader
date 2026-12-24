export class NonceManager {
  private readonly lastBySigner = new Map<string, number>();

  next(signerAddress: string, now = Date.now()): number {
    const key = signerAddress.toLowerCase();
    const previous = this.lastBySigner.get(key);
    const next = previous === undefined ? now : Math.max(now, previous + 1);
    this.lastBySigner.set(key, next);
    return next;
  }
}
