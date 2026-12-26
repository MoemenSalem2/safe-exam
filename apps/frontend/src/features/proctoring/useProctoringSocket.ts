import { useEffect, useRef, useState } from 'react';
import { WsProctoringEvent } from '@safe-exam/shared';
import { api } from '../../services/api.js';

export type ProctoringSocketState = 'connecting' | 'live' | 'polling' | 'disabled';

export interface UseProctoringSocketOptions {
  examId?: string;
  enabled?: boolean;
  maxEvents?: number;
  onRiskUpdated?: () => void;
  onAttemptStatus?: (event: WsProctoringEvent) => void;
  onSignalingMessage?: (event: WsProctoringEvent) => void;
}

export interface UseProctoringSocketResult {
  connectionState: ProctoringSocketState;
  events: WsProctoringEvent[];
  clearEvents: () => void;
  sendSignaling: (message: Record<string, unknown>) => boolean;
}

function buildWebSocketUrl(ticket: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/v1/ws/proctoring?ticket=${encodeURIComponent(ticket)}`;
}

/**
 * Subscribes to structured live proctoring telemetry events via a single-use WS ticket.
 * Never carries video or audio payloads. Falls back gracefully to HTTP polling state.
 */
export function useProctoringSocket({
  examId,
  enabled = true,
  maxEvents = 25,
  onRiskUpdated,
  onAttemptStatus,
  onSignalingMessage,
}: UseProctoringSocketOptions): UseProctoringSocketResult {
  const [connectionState, setConnectionState] = useState<ProctoringSocketState>(
    enabled && examId ? 'connecting' : 'disabled'
  );
  const [events, setEvents] = useState<WsProctoringEvent[]>([]);
  const onRiskUpdatedRef = useRef(onRiskUpdated);
  const onAttemptStatusRef = useRef(onAttemptStatus);
  const onSignalingRef = useRef(onSignalingMessage);
  const activeSocketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    onRiskUpdatedRef.current = onRiskUpdated;
  }, [onRiskUpdated]);

  useEffect(() => {
    onAttemptStatusRef.current = onAttemptStatus;
  }, [onAttemptStatus]);

  useEffect(() => {
    onSignalingRef.current = onSignalingMessage;
  }, [onSignalingMessage]);

  useEffect(() => {
    if (!enabled || !examId || typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      setConnectionState('polling');
      return;
    }

    let cancelled = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const scheduleReconnect = () => {
      if (cancelled) return;
      attempt += 1;
      setConnectionState('polling');
      const delayMs = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
      reconnectTimer = setTimeout(() => {
        void connect();
      }, delayMs);
    };

    const connect = async () => {
      if (cancelled) return;
      setConnectionState(attempt === 0 ? 'connecting' : 'polling');
      try {
        const { ticket } = await api.requestProctoringWsTicket(examId);
        if (cancelled) return;

        socket = new WebSocket(buildWebSocketUrl(ticket));
        activeSocketRef.current = socket;

        socket.onopen = () => {
          if (cancelled) {
            socket?.close();
            return;
          }
          attempt = 0;
          setConnectionState('live');
        };

        socket.onmessage = msg => {
          if (cancelled || typeof msg.data !== 'string') return;
          try {
            const parsed = JSON.parse(msg.data) as WsProctoringEvent;
            if (!parsed || !parsed.type || !parsed.timestamp) return;
            if (
              parsed.type === 'WEBRTC_OFFER' ||
              parsed.type === 'WEBRTC_ANSWER' ||
              parsed.type === 'WEBRTC_ICE'
            ) {
              onSignalingRef.current?.(parsed);
              return;
            }
            setEvents(prev => [parsed, ...prev].slice(0, maxEvents));
            if (parsed.type === 'RISK_UPDATED') {
              onRiskUpdatedRef.current?.();
            }
            if (parsed.type === 'ATTEMPT_STATUS') {
              onAttemptStatusRef.current?.(parsed);
            }
            if (parsed.type === 'SCREEN_SHARE_STARTED' || parsed.type === 'SCREEN_SHARE_STOPPED') {
              onSignalingRef.current?.(parsed);
            }
          } catch {
            // Ignore malformed socket frames cleanly
          }
        };

        socket.onerror = () => {
          if (!cancelled) {
            setConnectionState('polling');
          }
        };

        socket.onclose = () => {
          socket = null;
          if (!cancelled) {
            scheduleReconnect();
          }
        };
      } catch {
        if (!cancelled) {
          scheduleReconnect();
        }
      }
    };

    void connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
      }
      activeSocketRef.current = null;
    };
  }, [examId, enabled, maxEvents]);

  const sendSignaling = (message: Record<string, unknown>): boolean => {
    const ws = activeSocketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(message));
    return true;
  };

  return {
    connectionState,
    events,
    clearEvents: () => setEvents([]),
    sendSignaling,
  };
}
