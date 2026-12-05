import { Bell, BellOff } from 'lucide-react';

interface SilenceMonitoringButtonProps {
  silenced: boolean;
  onToggle: () => void;
  silencedCount?: number;
}

/**
 * Toggle button to silence or show noisy monitoring-system events.
 */
export function SilenceMonitoringButton({
  silenced,
  onToggle,
  silencedCount = 0,
}: SilenceMonitoringButtonProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={silenced}
      title={silenced ? 'Show monitoring-system events' : 'Silence monitoring-system events'}
      className={`btn flex items-center space-x-2 ${
        silenced
          ? 'bg-amber-100 text-amber-800 hover:bg-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:hover:bg-amber-900/50'
          : 'btn-secondary'
      }`}
    >
      {silenced ? <BellOff className="w-4 h-4" /> : <Bell className="w-4 h-4" />}
      <span>
        {silenced
          ? `monitoring-system silenced${silencedCount > 0 ? ` (${silencedCount})` : ''}`
          : 'Silence monitoring-system'}
      </span>
    </button>
  );
}
