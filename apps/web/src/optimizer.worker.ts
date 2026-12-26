import { optimizeActions, type OptimizeOptions, type OptimizeResult } from '../../../packages/optimizer/src/index.ts';
import type { SimConfig } from '../../../packages/kits/src/index.ts';

interface OptimizeRequest {
  requestId: number;
  config: SimConfig;
  options: OptimizeOptions;
}

interface OptimizeResponse {
  requestId: number;
  result?: OptimizeResult;
  error?: string;
}

// Keep this worker compatible with the DOM-only TypeScript lib used by the app; Vite supplies
// the dedicated worker global at runtime.
const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<OptimizeRequest>) => void) | null;
  postMessage(message: OptimizeResponse): void;
};

workerScope.onmessage = (event) => {
  const { requestId, config, options } = event.data;
  try {
    const result = optimizeActions(config, options);
    workerScope.postMessage({ requestId, result });
  } catch (error) {
    workerScope.postMessage({
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
