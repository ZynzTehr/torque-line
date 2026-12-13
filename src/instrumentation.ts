import type { Instrumentation } from "next";
import { extractErrorMeta, logError } from "@/server/logger";

export const onRequestError: Instrumentation.onRequestError = (err, request, context) => {
  const digest = typeof err === "object" && err !== null && "digest" in err && typeof err.digest === "string"
    ? err.digest
    : undefined;
  logError("next.request.error", {
    path: request.path.split("?")[0],
    method: request.method,
    routePath: context.routePath,
    routeType: context.routeType,
    ...(digest ? { digest } : {}),
    ...extractErrorMeta(err),
  });
};
