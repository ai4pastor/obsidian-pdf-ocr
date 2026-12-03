/**
 * 다음 일을 하기 전에 화면이 한 번 그려질 틈을 준다(진행 표시가 보이고 취소 단추가 눌리게).
 * 옵시디언 창이 가려지거나 최소화되면 브라우저가 타이머를 1초(오래되면 1분) 단위로 늦추므로,
 * 그때는 늦춰지지 않는 MessageChannel 로 차례만 넘긴다 — 여러 파일 변환이 뒤에서도 제 속도로 돈다.
 */
export function yieldToUi(ms = 30): Promise<void> {
  if (typeof document !== 'undefined' && document.hidden && typeof MessageChannel !== 'undefined') {
    return new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

/**
 * ms 만큼 기다린다 — 옵시디언 창이 가려져 있어도 제때 깨어난다.
 * 브라우저 타이머는 창이 가려지면 1초, 5분 넘게 가려지면 1분 단위로 늦어진다(감시 폴더가 파일을 몇 분 뒤에야 잡는다).
 * PC 에서는 늦춰지지 않는 Node 타이머를 쓰고, 그것이 없는 기기(휴대폰)에서는 브라우저 타이머를 쓴다.
 */
export function sleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      const nodeRequire = (window as unknown as { require?: (name: string) => unknown }).require;
      const timers = nodeRequire?.('timers') as { setTimeout?: (fn: () => void, ms: number) => unknown } | undefined;
      if (timers?.setTimeout) {
        timers.setTimeout(() => resolve(), ms);
        return;
      }
    } catch {
      // 아래 브라우저 타이머로
    }
    window.setTimeout(resolve, ms);
  });
}
