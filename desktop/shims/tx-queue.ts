// SECURECASEDESK_WIN_S1
// طابور معاملات لاتصال قاعدة بيانات واحد: تُنفَّذ المعاملات واحدة بعد أخرى بترتيب الوصول.
// فشل معاملة لا يوقف التي بعدها. من انتظر أكثر من المهلة يُرفض بوضوح (لا تعليق صامت).

export interface TxQueue {
  run<T>(task: () => Promise<T>): Promise<T>;
  waiting(): number;
}

export function createTxQueue(waitTimeoutMs: number = 30000): TxQueue {
  let tail: Promise<void> = Promise.resolve();
  let waiting = 0;
  return {
    waiting: () => waiting,
    run<T>(task: () => Promise<T>): Promise<T> {
      waiting++;
      const prev = tail;
      let finish: () => void = () => {};
      tail = new Promise<void>((res) => { finish = res; });
      let state: 'wait' | 'run' | 'skip' = 'wait';
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (state !== 'wait') return;
          state = 'skip';
          waiting--;
          reject(new Error('DB_TX_BUSY: انتظرت المعاملة طويلاً لانشغال قاعدة البيانات بعملية أخرى، لم يُحفظ شيء. أعد المحاولة.'));
        }, waitTimeoutMs);
        prev.then(() => {
          clearTimeout(timer);
          if (state === 'skip') { finish(); return; }
          state = 'run';
          waiting--;
          Promise.resolve().then(task).then(
            (v) => { finish(); resolve(v); },
            (e) => { finish(); reject(e); }
          );
        });
      });
    },
  };
}
