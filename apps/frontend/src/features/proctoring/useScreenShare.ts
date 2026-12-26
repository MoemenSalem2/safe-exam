import { useCallback, useEffect, useRef, useState } from 'react';
import { TelemetryEventInput, TelemetryEventMetadata, TelemetryEventType } from '@safe-exam/shared';
import { api } from '../../services/api.js';

export type ScreenShareState = 'idle' | 'starting' | 'sharing' | 'stopped' | 'error';

export interface UseScreenShareOptions {
  attemptId?: string;
  onTelemetryEvent?: (
    eventType: TelemetryEventInput['event_type'],
    metadata?: Partial<TelemetryEventMetadata>
  ) => void;
}

export interface UseScreenShareResult {
  shareState: ScreenShareState;
  errorMessage: string | null;
  startScreenShare: () => Promise<void>;
  stopScreenShare: () => void;
}

function buildStudentWsUrl(ticket: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/v1/ws/proctoring?ticket=${encodeURIComponent(ticket)}`;
}

/**
 * Strictly opt-in peer-to-peer screen share publisher using getDisplayMedia + WebRTC.
 * Video frames stream directly to the supervising instructor browser only; zero media is
 * ever uploaded, recorded, or persisted on SafeExam servers.
 */
export function useScreenShare({
  attemptId,
  onTelemetryEvent,
}: UseScreenShareOptions): UseScreenShareResult {
  const [shareState, setShareState] = useState<ScreenShareState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const onEventRef = useRef(onTelemetryEvent);

  useEffect(() => {
    onEventRef.current = onTelemetryEvent;
  }, [onTelemetryEvent]);

  const cleanupPeer = useCallback(() => {
    if (pcRef.current) {
      pcRef.current.onicecandidate = null;
      pcRef.current.close();
      pcRef.current = null;
    }
  }, []);

  const stopInternal = useCallback(
    (emitStopped: boolean) => {
      cleanupPeer();
      if (wsRef.current) {
        if (emitStopped && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({
              type: 'SCREEN_SHARE_STOPPED',
              payload: { reason: 'student_stopped' },
            })
          );
        }
        wsRef.current.onmessage = null;
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => {
          track.onended = null;
          track.stop();
        });
        streamRef.current = null;
      }
      if (emitStopped) {
        onEventRef.current?.(TelemetryEventType.SCREEN_SHARE_STOPPED, {
          event_source: 'display_capture',
        });
        setShareState('stopped');
      }
    },
    [cleanupPeer]
  );

  useEffect(() => {
    return () => {
      stopInternal(false);
    };
  }, [stopInternal]);

  const startScreenShare = useCallback(async () => {
    if (!attemptId) return;
    if (
      typeof navigator === 'undefined' ||
      typeof navigator.mediaDevices?.getDisplayMedia !== 'function'
    ) {
      setShareState('error');
      setErrorMessage('Screen sharing is not supported in this browser.');
      return;
    }

    setShareState('starting');
    setErrorMessage(null);

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      streamRef.current = stream;

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          stopInternal(true);
        };
      }

      const { ticket } = await api.requestStudentProctoringWsTicket(attemptId);
      const ws = new WebSocket(buildStudentWsUrl(ticket));
      wsRef.current = ws;

      const createOfferForSupervisor = async () => {
        if (!streamRef.current || typeof RTCPeerConnection === 'undefined') return;
        cleanupPeer();
        const pc = new RTCPeerConnection({ iceServers: [] });
        pcRef.current = pc;

        streamRef.current.getTracks().forEach(track => {
          pc.addTrack(track, streamRef.current!);
        });

        pc.onicecandidate = event => {
          if (event.candidate && ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: 'WEBRTC_ICE',
                payload: {
                  candidate: event.candidate.candidate,
                  sdp_mid: event.candidate.sdpMid ?? undefined,
                  sdp_m_line_index: event.candidate.sdpMLineIndex ?? undefined,
                },
              })
            );
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (ws.readyState === WebSocket.OPEN && offer.sdp) {
          ws.send(
            JSON.stringify({
              type: 'WEBRTC_OFFER',
              payload: { sdp: offer.sdp, sdp_type: 'offer' },
            })
          );
        }
      };

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'SCREEN_SHARE_STARTED',
            payload: { reason: 'student_shared' },
          })
        );
      };

      ws.onmessage = msg => {
        if (typeof msg.data !== 'string') return;
        try {
          const parsed = JSON.parse(msg.data) as {
            type?: string;
            payload?: {
              sdp?: string;
              sdp_type?: 'answer';
              candidate?: string;
              sdp_mid?: string;
              sdp_m_line_index?: number;
            };
          };
          if (parsed.type === 'SUPERVISOR_JOIN_REQUEST') {
            void createOfferForSupervisor();
          } else if (parsed.type === 'WEBRTC_ANSWER' && parsed.payload?.sdp && pcRef.current) {
            void pcRef.current.setRemoteDescription({
              type: 'answer',
              sdp: parsed.payload.sdp,
            });
          } else if (parsed.type === 'WEBRTC_ICE' && parsed.payload?.candidate && pcRef.current) {
            void pcRef.current.addIceCandidate({
              candidate: parsed.payload.candidate,
              sdpMid: parsed.payload.sdp_mid ?? null,
              sdpMLineIndex: parsed.payload.sdp_m_line_index ?? null,
            });
          }
        } catch {
          // Ignore malformed signaling messages
        }
      };

      ws.onclose = () => {
        cleanupPeer();
      };

      onEventRef.current?.(TelemetryEventType.SCREEN_SHARE_STARTED, {
        event_source: 'display_capture',
      });
      setShareState('sharing');
    } catch (err) {
      stopInternal(false);
      setShareState('error');
      setErrorMessage(
        err instanceof Error && err.message
          ? err.message
          : 'Screen sharing permission was denied or cancelled.'
      );
    }
  }, [attemptId, cleanupPeer, stopInternal]);

  const stopScreenShare = useCallback(() => {
    stopInternal(true);
  }, [stopInternal]);

  return {
    shareState,
    errorMessage,
    startScreenShare,
    stopScreenShare,
  };
}
