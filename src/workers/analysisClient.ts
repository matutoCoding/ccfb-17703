/** Worker 主线程封装:提交分析任务,Promise 化 */
import type { AnalysisReport, DamageReport } from '../types';

interface AnalyzeArgs {
  ref: ImageData;
  tr: ImageData;
  dpi: number;
  includeDamage: boolean;
  odToGsmA: number;
  odToGsmB: number;
}

let analysisWorker: Worker | null = null;
const pending = new Map<string, {
  resolve: (v: { analysis: AnalysisReport; damage: DamageReport | null }) => void;
  reject: (e: Error) => void;
}>();

function getAnalysisWorker(): Worker {
  if (!analysisWorker) {
    analysisWorker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    analysisWorker.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as {
        jobId: string;
        type: string;
        analysis?: AnalysisReport;
        damage?: DamageReport | null;
        message?: string;
      };
      const job = pending.get(msg.jobId);
      if (!job) return;
      pending.delete(msg.jobId);
      if (msg.type === 'analyzeDone') {
        job.resolve({ analysis: msg.analysis!, damage: msg.damage ?? null });
      } else {
        job.reject(new Error(msg.message ?? '分析失败'));
      }
    };
    analysisWorker.onerror = (e) => {
      const err = new Error(e.message || 'Worker 错误');
      for (const [id, job] of pending) {
        job.reject(err);
        pending.delete(id);
      }
    };
  }
  return analysisWorker;
}

let seq = 0;

export function analyzeInWorker(args: AnalyzeArgs): Promise<{
  analysis: AnalysisReport; damage: DamageReport | null;
}> {
  const jobId = `job_${++seq}`;
  return new Promise((resolve, reject) => {
    pending.set(jobId, { resolve, reject });
    getAnalysisWorker().postMessage({
      type: 'analyze',
      jobId,
      ref: args.ref,
      tr: args.tr,
      dpi: args.dpi,
      includeDamage: args.includeDamage,
      odToGsmA: args.odToGsmA,
      odToGsmB: args.odToGsmB,
    });
  });
}
