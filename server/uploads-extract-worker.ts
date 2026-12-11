// Runs in a worker thread (see officeText in uploads-extract.ts): parses one office file and posts back its text, cut to
// a little over 2 MB. It imports nothing from the app so it loads the same under the tsx loader and plain node.
import { parentPort, workerData } from 'node:worker_threads';
import { OfficeParser } from 'officeparser';

const MAX_CHARS = 2 * 1024 * 1024 + 1024;

try {
  const { filePath, limits } = workerData as { filePath: string; limits: Record<string, number> };
  const ast = await OfficeParser.parseOffice(filePath, { ocr: false, extractAttachments: false, decompressionLimits: limits });
  const { value } = await ast.to('text');
  parentPort?.postMessage({ text: String(value).slice(0, MAX_CHARS) });
} catch (err) {
  parentPort?.postMessage({ error: String((err as Error)?.message ?? err) });
}
