import { toast } from '../lib/store';
import { IconCheck } from './icons';

export function Toast() {
  const t = toast.value;
  return (
    <div class="toast-host" aria-live="polite">
      {t && (
        <div class={`toast toast-${t.tone ?? 'info'}`} key={t.id} role="status">
          {t.tone === 'ok' && <span class="toast-icon"><IconCheck size={16} /></span>}
          <span>{t.text}</span>
          {t.action && <button class="toast-action" onClick={() => { t.action!.run(); toast.value = null; }}>{t.action.label}</button>}
        </div>
      )}
    </div>
  );
}
