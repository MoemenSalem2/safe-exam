import nodemailer, { type Transporter } from 'nodemailer';
import { env } from '../config/env.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface EmailPreviewRecord {
  to: string;
  subject: string;
  sentAt: string;
  messageId: string;
  textLength: number;
  transport: 'smtp' | 'local-preview';
}

export interface EmailSendResult {
  messageId: string;
  transport: 'smtp' | 'local-preview';
  accepted: boolean;
}

const MAX_PREVIEWS = 50;

export class EmailService {
  private transporter: Transporter | null = null;
  private previews: EmailPreviewRecord[] = [];
  private transportMode: 'smtp' | 'local-preview' = 'local-preview';

  private getTransporter(): Transporter {
    if (this.transporter) {
      return this.transporter;
    }

    if (env.SMTP_HOST.trim() !== '') {
      this.transportMode = 'smtp';
      this.transporter = nodemailer.createTransport({
        host: env.SMTP_HOST.trim(),
        port: env.SMTP_PORT,
        secure: env.SMTP_SECURE === 'true',
        auth:
          env.SMTP_USER.trim() !== ''
            ? {
                user: env.SMTP_USER,
                pass: env.SMTP_PASS,
              }
            : undefined,
      });
    } else {
      // Keeps dev/test offline without leaking message bodies or reset tokens into stdout.
      this.transportMode = 'local-preview';
      this.transporter = nodemailer.createTransport({
        jsonTransport: true,
      });
    }

    return this.transporter;
  }

  public isSmtpConfigured(): boolean {
    return env.SMTP_HOST.trim() !== '';
  }

  public async sendMail(message: EmailMessage): Promise<EmailSendResult> {
    const transporter = this.getTransporter();
    const info = await transporter.sendMail({
      from: env.SMTP_FROM,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });

    const messageId = String(info.messageId || 'unknown');

    if (this.transportMode === 'local-preview') {
      this.previews.push({
        to: message.to,
        subject: message.subject,
        sentAt: new Date().toISOString(),
        messageId,
        textLength: message.text.length,
        transport: 'local-preview',
      });
      if (this.previews.length > MAX_PREVIEWS) {
        this.previews.shift();
      }

      if (env.NODE_ENV !== 'test') {
        // eslint-disable-next-line no-console
        console.log(
          `[email:local-preview] queued subject="${message.subject}" messageId=${messageId}`
        );
      }
    }

    return {
      messageId,
      transport: this.transportMode,
      accepted: true,
    };
  }

  public getPreviewMetadata(): EmailPreviewRecord[] {
    return [...this.previews];
  }

  public clearPreviews(): void {
    this.previews = [];
  }
}

export const emailService = new EmailService();
