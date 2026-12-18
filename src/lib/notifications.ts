import { prisma } from '@/lib/prisma';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import { NotificationEvent, RecipientType } from '@prisma/client';
import { captureMessage } from '@/lib/sentry';
import { smtpTlsOptions } from '@/lib/smtp-tls';
import { sendEmail as sendPlatformEmail } from '@/lib/email';

// Global transporter cache to prevent re-instantiation
let cachedTransporter: nodemailer.Transporter | null = null;
let lastConfigHash: string = '';

export const sendServerEmail = async (
    recipient: string,
    subject: string,
    body: string,
    triggerReason: string
) => {
    try {
        console.log(`[ServerNotification] Sending Email to ${recipient}`, { subject });

        // Enforce staging quarantine uniformly before touching any transport
        if (
            process.env.DISABLE_OUTBOUND_NOTIFICATIONS === 'true' ||
            process.env.MOCK_NOTIFICATIONS === 'true'
        ) {
            await prisma.notificationLog.create({
                data: {
                    id: crypto.randomUUID(),
                    recipient,
                    type: 'Email',
                    subject,
                    body,
                    triggerReason,
                    status: 'Quarantined',
                },
            }).catch(() => undefined);
            return false;
        }

        // 1. Fetch tenant/legacy Integration Config override if explicitly configured
        const config = await prisma.integrationConfig.findUnique({
            where: { type: 'EMAIL' },
        }).catch(() => null);

        if (!config || !config.isEnabled) {
            // Fall back to canonical platform email sender (Resend API / SendGrid / platform_settings SMTP)
            const platformResult = await sendPlatformEmail({
                to: recipient,
                subject,
                html: body,
            });
            if (platformResult.sent) {
                await prisma.notificationLog.create({
                    data: {
                        id: crypto.randomUUID(),
                        recipient,
                        type: 'Email',
                        subject,
                        body,
                        triggerReason,
                        status: 'Sent',
                    },
                }).catch(() => undefined);
                return true;
            }
            if (platformResult.reason === 'quarantined_in_staging') {
                await prisma.notificationLog.create({
                    data: {
                        id: crypto.randomUUID(),
                        recipient,
                        type: 'Email',
                        subject,
                        body,
                        triggerReason,
                        status: 'Quarantined',
                    },
                }).catch(() => undefined);
                return false;
            }
            if (
                platformResult.reason === 'resend_error' ||
                platformResult.reason === 'sendgrid_error' ||
                platformResult.reason === 'smtp_error' ||
                platformResult.reason === 'network_error'
            ) {
                await prisma.notificationLog.create({
                    data: {
                        id: crypto.randomUUID(),
                        recipient,
                        type: 'Email',
                        subject,
                        body,
                        triggerReason,
                        status: 'Failed',
                    },
                }).catch(() => undefined);
                return false;
            }

            // G19: neither IntegrationConfig nor canonical platform email transport is configured.
            console.warn('[ServerNotification] Email transport missing/disabled. Logging as Mock Sent.');
            captureMessage(
                `Email to ${recipient} not sent: email transport is missing or disabled`,
                { level: 'warning', context: 'notifications.sendServerEmail.mock', extra: { recipient, subject, triggerReason } },
            );
            try {
                await prisma.notificationLog.create({
                    data: {
                        id: crypto.randomUUID(),
                        recipient,
                        type: 'Email',
                        subject,
                        body,
                        triggerReason,
                        status: 'MockSent',
                    },
                });
            } catch (logError) {
                console.error('[ServerNotification] Failed to log mock-sent:', logError);
            }
            return true;
        }

        // 2. Configure Transporter (Reuse if possible)
        const encryption = (config.encryption || (config.port === '465' ? 'ssl' : 'tls')).trim();
        const passwordHash = crypto.createHash('sha256').update(config.password || '').digest('hex').slice(0, 12);
        const configHash = `${config.host}:${config.port}:${config.username}:${passwordHash}:${encryption}:${process.env.SMTP_ALLOW_INSECURE_TLS ?? ''}`;

        if (!cachedTransporter || lastConfigHash !== configHash) {
            console.log('[ServerNotification] Initializing new SMTP Transporter');
            cachedTransporter = nodemailer.createTransport({
                host: config.host!,
                port: parseInt(config.port || '587', 10),
                secure: encryption.toUpperCase() === 'SSL' || config.port === '465',
                auth: {
                    user: config.username!,
                    pass: config.password!,
                },
                ...smtpTlsOptions(config.host!, encryption),
            });
            lastConfigHash = configHash;
        }

        // 3. Send Email using cached transporter
        await cachedTransporter.sendMail({
            from: `"${config.fromName}" <${config.senderEmail}>`,
            to: recipient,
            subject,
            html: body,
        });

        // 4. Log Success
        await prisma.notificationLog.create({
            data: {
                id: crypto.randomUUID(),
                recipient,
                type: 'Email',
                subject,
                body,
                triggerReason,
                status: 'Sent',
            }
        });

        return true;

    } catch (error) {
        console.error('[ServerNotification] Failed to send email:', error);

        // Log Failure
        try {
            await prisma.notificationLog.create({
                data: {
                    id: crypto.randomUUID(),
                    recipient,
                    type: 'Email',
                    subject,
                    body,
                    triggerReason,
                    status: 'Failed',
                }
            });
        } catch (logError) {
            console.error('[ServerNotification] Failed to log failure:', logError);
        }

        return false;
    }
};

export const processNotificationRules = async (
    event: string,
    data: Record<string, unknown>,
    explicitRecipient?: string
) => {
    try {
        console.log(`[ServerNotification] Processing Rules for Event: ${event}`);

        // 1. Fetch enabled rules for this event
        const rules = await prisma.notificationRule.findMany({
            where: {
                event: event as NotificationEvent,
                isEnabled: true,
            },
            include: {
                template: true,
            },
        });

        if (rules.length === 0) {
            console.log(`[ServerNotification] No enabled rules found for ${event}`);
            return;
        }

        let sentCount = 0;

        for (const rule of rules) {
            const template = rule.template;
            if (!template) {
                console.warn(`[ServerNotification] Rule ${rule.id} has no template`);
                continue;
            }

            // 2. Determine Recipients
            const recipients: string[] = [];

            const rTypes: RecipientType[] = rule.recipientTypes;

            if (rTypes.includes('ASSIGNEE') && explicitRecipient) {
                recipients.push(explicitRecipient);
            }
            if (rTypes.includes('FLEET_MANAGER')) {
                // Mock logic or fetch actual fleet manager
                recipients.push('fleet.manager@example.com');
            }
            if (rTypes.includes('CUSTOM')) {
                rule.specificRecipientIds.forEach(recipient => {
                    try {
                        const parsed = JSON.parse(recipient);
                        if (parsed.email) recipients.push(parsed.email);
                    } catch {
                        recipients.push(recipient);
                    }
                });
            }

            // 3. Process each channel and recipient
            for (const channel of rule.channels) {
                if (channel === 'EMAIL') {
                    for (const recipient of recipients) {
                        // 4. Render Template
                        let subject = template.subject || 'Notification';
                        let body = template.body;

                        Object.keys(data).forEach(key => {
                            const placeholder = `{{${key}}}`;
                            subject = subject.replace(new RegExp(placeholder, 'g'), String(data[key] || ''));
                            body = body.replace(new RegExp(placeholder, 'g'), String(data[key] || ''));
                        });

                        // 5. Send
                        await sendServerEmail(recipient, subject, body, event);
                        sentCount++;
                    }
                }
                // Add SMS/Whatsapp logic here if needed
            }
        }


        console.log(`[ServerNotification] Processed ${sentCount} notifications for ${event}`);
        return { sent: sentCount, failed: 0 }; // TODO: Track actual failures better

    } catch (error) {
        console.error('[ServerNotification] Error processing rules:', error);
        return { sent: 0, failed: 1, error: String(error) };
    }
};
