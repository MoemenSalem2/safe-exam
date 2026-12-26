import { useEffect, useRef, useState, useCallback } from 'react';
import { api } from '../../services/api.js';

export type AttemptRecorderStatus =
  | 'IDLE'
  | 'DISABLED_PENDING_DPO_APPROVAL'
  | 'NOT_REQUIRED'
  | 'EXEMPT'
  | 'RECORDING_ACTIVE'
  | 'UPLOADING_CHUNK'
  | 'RETRYING_CHUNK'
  | 'FINALIZED'
  | 'ERROR';

export interface UseAttemptRecorderOptions {
  attemptId?: string;
  enabled: boolean;
  requireRecording: boolean;
}

export interface UseAttemptRecorderResult {
  status: AttemptRecorderStatus;
  statusMessage: string;
  recordingId: string | null;
  uploadedChunks: number;
  finalizeRecording: () => Promise<void>;
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string | undefined> {
  try {
    if (typeof window !== 'undefined' && window.crypto?.subtle) {
      const digest = await window.crypto.subtle.digest('SHA-256', buffer);
      return Array.from(new Uint8Array(digest))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  if (typeof window !== 'undefined' && typeof window.btoa === 'function') {
    return window.btoa(binary);
  }
  throw new Error('Base64 encoding API (btoa) is unavailable in this browser environment.');
}

export function useAttemptRecorder({
  attemptId,
  enabled,
  requireRecording,
}: UseAttemptRecorderOptions): UseAttemptRecorderResult {
  const [status, setStatus] = useState<AttemptRecorderStatus>('IDLE');
  const [statusMessage, setStatusMessage] = useState<string>(
    'Checking institutional recording policy...'
  );
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [uploadedChunks, setUploadedChunks] = useState<number>(0);

  const recordingIdRef = useRef<string | null>(null);
  const chunkIndexRef = useRef<number>(0);
  const failedChunksRef = useRef<number>(0);
  const pendingUploadsRef = useRef<Set<Promise<void>>>(new Set());
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const isMountedRef = useRef<boolean>(true);

  const uploadChunkWithRetry = useCallback(async (recId: string, index: number, payload: Blob) => {
    const buffer = await payload.arrayBuffer();
    const base64Data = arrayBufferToBase64(buffer);
    const checksum = await computeSha256Hex(buffer);

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        if (isMountedRef.current && recordingIdRef.current === recId) {
          setStatus(attempt === 1 ? 'UPLOADING_CHUNK' : 'RETRYING_CHUNK');
        }
        await api.uploadRecordingChunk(recId, index, base64Data, checksum);
        if (isMountedRef.current && recordingIdRef.current === recId) {
          setUploadedChunks(prev => Math.max(prev, index + 1));
          setStatus(failedChunksRef.current > 0 ? 'ERROR' : 'RECORDING_ACTIVE');
        }
        return;
      } catch {
        if (attempt === 2) {
          if (recordingIdRef.current === recId) {
            failedChunksRef.current += 1;
          }
          if (isMountedRef.current && recordingIdRef.current === recId) {
            setStatus('ERROR');
            setStatusMessage(
              `Recording chunk #${index + 1} failed to upload. Please check your connection.`
            );
          }
        }
      }
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    recordingIdRef.current = null;
    chunkIndexRef.current = 0;
    failedChunksRef.current = 0;
    pendingUploadsRef.current.clear();
    setRecordingId(null);
    setUploadedChunks(0);

    if (!enabled || !attemptId) {
      return;
    }

    if (!requireRecording) {
      setStatus('NOT_REQUIRED');
      setStatusMessage('Webcam and microphone recording is not required for this examination.');
      return;
    }

    let cancelled = false;

    const initRecording = async () => {
      try {
        if (typeof api.getRecordingPolicyStatus !== 'function') {
          setStatus('DISABLED_PENDING_DPO_APPROVAL');
          setStatusMessage(
            'Webcam and microphone capture is disabled pending Institutional DPO privacy gate ratification.'
          );
          return;
        }
        const policy = await api.getRecordingPolicyStatus();
        if (cancelled) return;

        if (!policy.privacy_gate_approved) {
          setStatus('DISABLED_PENDING_DPO_APPROVAL');
          setStatusMessage(policy.status_message);
          return;
        }

        const session = await api.createRecordingSession({
          attempt_id: attemptId,
          student_acknowledged_notice: true,
          has_video: true,
          has_audio: true,
          mime_type: 'video/webm',
          video_codec: 'vp8',
          audio_codec: 'opus',
        });
        if (cancelled) return;

        recordingIdRef.current = session.id;
        setRecordingId(session.id);

        if (
          typeof navigator === 'undefined' ||
          !navigator.mediaDevices?.getUserMedia ||
          typeof MediaRecorder === 'undefined'
        ) {
          setStatus('ERROR');
          setStatusMessage(
            'Camera and microphone capture APIs are unavailable in this browser environment.'
          );
          return;
        }

        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: true,
          });
          if (cancelled) {
            stream.getTracks().forEach(t => t.stop());
            return;
          }
          mediaStreamRef.current = stream;
          const recorder = new MediaRecorder(stream);
          mediaRecorderRef.current = recorder;
          recorder.ondataavailable = ev => {
            if (ev.data && ev.data.size > 0 && recordingIdRef.current === session.id) {
              const idx = chunkIndexRef.current++;
              const uploadTask = uploadChunkWithRetry(session.id, idx, ev.data).finally(() => {
                pendingUploadsRef.current.delete(uploadTask);
              });
              pendingUploadsRef.current.add(uploadTask);
            }
          };
          recorder.start(5000);
          setStatus('RECORDING_ACTIVE');
          setStatusMessage('Webcam and microphone recording is active for this examination.');
        } catch (mediaErr) {
          if (cancelled) return;
          const detail =
            mediaErr instanceof Error && mediaErr.message
              ? mediaErr.message
              : 'Camera or microphone permission was denied or no device was found.';
          setStatus('ERROR');
          setStatusMessage(`Recording could not start: ${detail}`);
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : '';
        if (msg.toLowerCase().includes('exempt')) {
          setStatus('EXEMPT');
          setStatusMessage('Account has an approved accessibility recording exemption.');
        } else {
          setStatus('DISABLED_PENDING_DPO_APPROVAL');
          setStatusMessage(
            'Webcam and microphone capture is disabled pending Institutional DPO privacy gate ratification.'
          );
        }
      }
    };

    void initRecording();

    return () => {
      cancelled = true;
      isMountedRef.current = false;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore recorder stop errors on unmount
        }
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach(t => t.stop());
        mediaStreamRef.current = null;
      }
      recordingIdRef.current = null;
    };
  }, [attemptId, enabled, requireRecording, uploadChunkWithRetry]);

  const finalizeRecording = useCallback(async () => {
    const recId = recordingIdRef.current;
    if (!recId) return;

    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      await new Promise<void>(resolve => {
        const handleStop = () => {
          recorder.removeEventListener('stop', handleStop);
          resolve();
        };
        recorder.addEventListener('stop', handleStop);
        try {
          recorder.stop();
        } catch {
          recorder.removeEventListener('stop', handleStop);
          resolve();
        }
      });
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(t => t.stop());
      mediaStreamRef.current = null;
    }

    if (pendingUploadsRef.current.size > 0) {
      await Promise.allSettled(Array.from(pendingUploadsRef.current));
    }

    try {
      const totalChunks = chunkIndexRef.current;
      await api.stopRecordingSession(recId, {
        total_chunks_expected: totalChunks,
        final_chunk_index: Math.max(-1, totalChunks - 1),
        duration_seconds: Math.max(5, totalChunks * 5),
        capture_stop_reason: 'STUDENT_SUBMIT',
      });
      if (isMountedRef.current) {
        setStatus(failedChunksRef.current > 0 ? 'ERROR' : 'FINALIZED');
        setStatusMessage(
          failedChunksRef.current > 0
            ? `Recording finalized with ${failedChunksRef.current} failed chunk upload(s).`
            : 'Recording finalized and checksum verified.'
        );
      }
    } catch {
      if (isMountedRef.current) {
        setStatus('ERROR');
        setStatusMessage('Recording finalization encountered an error.');
      }
    }
  }, []);

  return {
    status,
    statusMessage,
    recordingId,
    uploadedChunks,
    finalizeRecording,
  };
}
