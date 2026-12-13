import "server-only";

/** The slice of object storage the app uses; the Neon bucket in production, memory in tests. */
export interface ObjectStore {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  /** `signal` aborts the request, including its retries. */
  get(key: string, options?: { signal?: AbortSignal }): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  delete(key: string): Promise<void>;
  /** Removes keys in batches, returning how many succeeded and any keys that could not be removed. */
  deleteMany?(keys: string[]): Promise<{ deleted: number; failed: string[] }>;
  /** Removes every object whose key starts with `prefix`, carrying on past a failed one. */
  deletePrefix(prefix: string): Promise<{ deleted: number; failed: number; failedKeys?: string[] }>;
}

const STORAGE_TIMEOUT_MS = 30_000;
const DELETE_BATCH_SIZE = 100;

/** Deletes each listed key in turn; a failure is counted, not thrown, so one bad object can't strand the rest. */
async function deleteEach(keys: string[], remove: (key: string) => Promise<void>) {
  let deleted = 0;
  const failedKeys: string[] = [];
  for (const key of keys) {
    try {
      await remove(key);
      deleted++;
    } catch {
      failedKeys.push(key);
    }
  }
  return { deleted, failed: failedKeys.length, failedKeys };
}

export const ATTACHMENTS_BUCKET = "attachments";
let neonStore: ObjectStore | null = null;

/**
 * Neon Object Storage through the Files SDK's neon adapter. Credentials, endpoint, and region come from
 * the AWS_* variables `neon env pull` writes; they are branch-scoped. Created on first use.
 */
export async function neonObjectStore(): Promise<ObjectStore> {
  if (neonStore) return neonStore;
  if (!process.env.AWS_ENDPOINT_URL_S3) throw new Error("Object storage is not configured. Declare the bucket in neon.ts and run `neon deploy`.");
  const [{ Files, FilesError }, { neon }] = await Promise.all([import("files-sdk"), import("files-sdk/neon")]);
  const files = new Files({ adapter: neon({ bucket: ATTACHMENTS_BUCKET }) });

  const deleteMany = async (keys: string[]): Promise<{ deleted: number; failed: string[] }> => {
    let deleted = 0;
    const failed: string[] = [];
    for (let i = 0; i < keys.length; i += DELETE_BATCH_SIZE) {
      const chunk = keys.slice(i, i + DELETE_BATCH_SIZE);
      try {
        const res = await files.delete(chunk);
        deleted += res.results.length;
        if (res.errors?.length) {
          for (const err of res.errors) failed.push(err.key);
        }
      } catch {
        const fallback = await deleteEach(chunk, (key) => files.delete(key, { signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) }));
        deleted += fallback.deleted;
        failed.push(...fallback.failedKeys);
      }
    }
    return { deleted, failed };
  };

  neonStore = {
    async put(key, bytes, contentType) {
      await files.upload(key, bytes, { contentType, signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) });
    },
    async get(key, options) {
      // One round trip: a missing object comes back as NotFound. Transient provider errors are retried.
      try {
        const file = await files.download(key, {
          retries: 2,
          signal: options?.signal ?? AbortSignal.timeout(STORAGE_TIMEOUT_MS),
        });
        return { bytes: new Uint8Array(await file.arrayBuffer()), contentType: file.contentType };
      } catch (error) {
        if (error instanceof FilesError && error.code === "NotFound") return null;
        throw error;
      }
    },
    async delete(key) {
      await files.delete(key, { signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) });
    },
    deleteMany,
    async deletePrefix(prefix) {
      // List everything first, so deleting never shifts the listing's pages under it.
      const keys: string[] = [];
      for await (const file of files.listAll({ prefix, signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) })) {
        keys.push(file.key);
      }
      const res = await deleteMany(keys);
      return { deleted: res.deleted, failed: res.failed.length, failedKeys: res.failed };
    },
  };
  return neonStore;
}

export function memoryObjectStore(): ObjectStore & { keys(): string[] } {
  const map = new Map<string, { bytes: Uint8Array; contentType: string }>();
  return {
    async put(key, bytes, contentType) { map.set(key, { bytes, contentType }); },
    async get(key) { return map.get(key) ?? null; },
    async delete(key) { map.delete(key); },
    async deleteMany(keys) {
      const res = await deleteEach(keys, (k) => this.delete(k));
      return { deleted: res.deleted, failed: res.failedKeys };
    },
    async deletePrefix(prefix) {
      const keys = [...map.keys()].filter((k) => k.startsWith(prefix));
      const res = await deleteEach(keys, (k) => this.delete(k));
      return { deleted: res.deleted, failed: res.failed, failedKeys: res.failedKeys };
    },
    keys: () => [...map.keys()],
  };
}
