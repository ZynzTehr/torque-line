"use client";

import { useCallback, useState } from "react";

export const NETWORK_ERROR = "We couldn't reach the server. Check your connection and try again.";
export const PHOTO_READ_ERROR = "That photo couldn't be read. Try a JPEG, or enter it manually.";

/**
 * Shared client action runner: tracks pending/error state and catches rejected promises
 * (dropped connections, undecodable photos, server exceptions) so actions never fail silently.
 */
export function useAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async <T,>(
    fn: () => Promise<T>,
    fallbackMessage = NETWORK_ERROR,
  ): Promise<T | undefined> => {
    setPending(true);
    setError(null);
    try {
      return await fn();
    } catch {
      setError(fallbackMessage);
      return undefined;
    } finally {
      setPending(false);
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { pending, error, setError, clearError, run };
}
