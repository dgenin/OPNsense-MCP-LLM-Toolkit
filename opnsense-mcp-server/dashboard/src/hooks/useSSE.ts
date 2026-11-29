import { useEffect, useState, useCallback, useMemo } from 'react';

export interface SSEEvent {
  id: string;
  type: string;
  timestamp: Date;
  pluginId: string;
  severity: string;
  source?: string;
  data: any;
}

const KNOWN_EVENT_TYPES = [
  'message',
  'connected',
  'mcp.tool.called',
  'mcp.tool.failed',
  'metrics.collected',
  'monitor.metrics.collected',
  'plugin.loaded',
  'plugin.started',
  'plugin.stopped',
  'plugin.health.changed',
  'firewall.metrics.collected',
  'ids.metrics.collected',
  'vpn.metrics.collected',
  'dhcp.reconfigured',
  'firewall.rule.created',
  'firewall.rule.updated',
  'firewall.rule.deleted',
  'firewall.rule.toggled',
  'firewall.rules.reloaded',
  'firewall.alias.created',
  'firewall.alias.updated',
  'firewall.alias.deleted',
  'firewall.aliases.reloaded',
  'nat.mode.updated',
  'nat.port_forward.created',
  'nat.port_forward.deleted',
  'network.vlan.created',
  'network.vlan.deleted',
  'vpn.tunnel.connected',
  'vpn.tunnel.disconnected',
  'vpn.openvpn.started',
  'vpn.openvpn.stopped',
  'vpn.openvpn.session.connected',
  'vpn.openvpn.session.disconnected',
  'vpn.wireguard.server.created',
  'vpn.wireguard.server.deleted',
  'vpn.wireguard.client.created',
  'vpn.wireguard.client.deleted',
  'ids.alert',
  'security.ids.alert',
  'ids.rules.updated',
  'ids.ip.blocked',
  'cert.imported',
  'cert.deleted',
  'cert.letsencrypt.requested',
  'cert.letsencrypt.renewed',
  'security.cert.expiring',
  'monitor.cpu.high',
  'monitor.memory.high',
  'monitor.disk.high',
  'dhcp.static_mapping.created',
  'dhcp.static_mapping.deleted',
  'dns.override.created',
  'dns.override.deleted',
  'dns.domains.blocked',
  'traffic.pipe.created',
  'traffic.pipe.updated',
  'traffic.pipe.deleted',
  'traffic.queue.created',
  'traffic.queue.deleted',
  'traffic.rule.created',
  'traffic.rule.deleted',
  'traffic.changes.applied',
  'backup.created',
  'backup.restored',
  'service.started',
  'service.stopped',
  'service.restarted',
];

export function useSSE(url: string, filter?: { types?: string[]; severity?: string[] }) {
  const [events, setEvents] = useState<SSEEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filterKey = useMemo(() => JSON.stringify(filter), [filter]);

  useEffect(() => {
    let isMounted = true;

    // Seed initial history so events emitted prior to opening the dashboard are visible
    const historyParams = new URLSearchParams({ limit: '100' });
    if (filter?.types) {
      filter.types.forEach(type => historyParams.append('types', type));
    }
    if (filter?.severity) {
      filter.severity.forEach(sev => historyParams.append('severity', sev));
    }

    fetch(`/api/events/history?${historyParams}`)
      .then(res => (res.ok ? res.json() : null))
      .then(payload => {
        if (!isMounted || !Array.isArray(payload?.events)) return;
        const historical: SSEEvent[] = payload.events
          .map((raw: any) => {
            const ts = raw.timestamp ? new Date(raw.timestamp) : new Date();
            return {
              id: raw.id || `hist-${Math.random().toString(36).substr(2, 8)}`,
              type: raw.type || 'message',
              timestamp: isNaN(ts.getTime()) ? new Date() : ts,
              pluginId: raw.pluginId || raw.source || 'system',
              severity: raw.severity || 'info',
              source: raw.source,
              data: raw.data,
            };
          })
          .reverse();
        setEvents(prev => {
          const seen = new Set(prev.map(e => e.id));
          const merged = [...prev, ...historical.filter(e => !seen.has(e.id))];
          return merged.slice(0, 1000);
        });
      })
      .catch(() => {
        // Ignore history fetch failure if SSE server is offline
      });

    // Build URL with query parameters
    const params = new URLSearchParams();
    if (filter?.types) {
      filter.types.forEach(type => params.append('types', type));
    }
    if (filter?.severity) {
      filter.severity.forEach(sev => params.append('severity', sev));
    }

    const fullUrl = params.toString() ? `${url}?${params}` : url;
    const eventSource = new EventSource(fullUrl);

    eventSource.onopen = () => {
      setConnected(true);
      setError(null);
    };

    eventSource.onerror = () => {
      setConnected(false);
      setError('Connection lost');
    };

    const handleEvent = (e: MessageEvent) => {
      try {
        const rawData = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        const ts = rawData.timestamp ? new Date(rawData.timestamp) : new Date();
        const safeTs = isNaN(ts.getTime()) ? new Date() : ts;

        const event: SSEEvent = {
          id: rawData.id || e.lastEventId || `event-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
          type: e.type || rawData.type || 'message',
          timestamp: safeTs,
          pluginId: rawData.pluginId || rawData.source || 'system',
          severity: rawData.severity || 'info',
          source: rawData.source,
          data: rawData.data !== undefined ? rawData.data : rawData,
        };

        setEvents(prev => {
          if (prev.some(existing => existing.id === event.id)) return prev;
          return [event, ...prev].slice(0, 1000);
        });
      } catch (err) {
        console.error('Error parsing SSE event:', err);
      }
    };

    eventSource.onmessage = handleEvent;
    for (const evtType of KNOWN_EVENT_TYPES) {
      eventSource.addEventListener(evtType, handleEvent);
    }

    return () => {
      isMounted = false;
      eventSource.close();
      for (const evtType of KNOWN_EVENT_TYPES) {
        eventSource.removeEventListener(evtType, handleEvent);
      }
      setConnected(false);
    };
  }, [url, filterKey]);

  const clearEvents = useCallback(() => {
    setEvents([]);
  }, []);

  return { events, connected, error, clearEvents };
}
