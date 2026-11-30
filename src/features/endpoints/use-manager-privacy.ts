import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import type { ConnectionChoices } from './manager-contract';

/** Cover private rows/candidates on backgrounding and until ownership is rechecked on return. */
export function useManagerPrivacy(
  focused: boolean,
  hasPrivateRows: boolean,
  choices: ConnectionChoices | null,
  reload: () => Promise<void>,
  discardChoices: (choices: ConnectionChoices) => void,
) {
  const [covered, setCovered] = useState(false);
  const [validated, setValidated] = useState<ConnectionChoices | null>(null);
  const sensitive = hasPrivateRows || !!choices?.stillOwned;
  useEffect(() => {
    if (!sensitive || !focused) return;
    let active = true;
    let version = 0;
    async function check(hide: boolean) {
      const started = ++version;
      if (hide) setCovered(true);
      const [owns] = await Promise.all([
        choices?.stillOwned ? choices.stillOwned().catch(() => false) : true,
        reload(),
      ]);
      if (!active || started !== version || AppState.currentState !== 'active') return;
      if (!owns && choices) discardChoices(choices);
      setValidated(owns ? choices : null);
      setCovered(false);
    }
    if (AppState.currentState === 'active') void check(true);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check(true);
      else {
        version++;
        setCovered(true);
      }
    });
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void check(false);
    }, 30_000);
    return () => {
      active = false;
      clearInterval(timer);
      subscription.remove();
    };
  }, [choices, sensitive, focused, discardChoices, reload]);
  return (
    sensitive &&
    (!focused ||
      AppState.currentState !== 'active' ||
      covered ||
      (!!choices?.stillOwned && validated !== choices))
  );
}
