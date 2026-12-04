import { EmailLog, EnhancedMaintenanceRequest } from '@/types/maintenance';
import nodemailer from 'nodemailer';
import { prisma } from '@/lib/prisma';
import { smtpTlsOptions } from '@/lib/smtp-tls';
import { sendEmail as sendPlatformEmail } from '@/lib/email';

/**
 * Classifies a nodemailer send failure by which SMTP command was in
 * flight, not by error-code string alone — the same code (e.g. a
 * timeout) means something different depending on whether the message
 * body had already started transmitting.
 *
 * DEFINITE_FAILURE: the failure occurred at or before RCPT — nothing was
 * ever sent, safe to retry.
 * UNCERTAIN: failure during/after DATA, or no identifiable command — the
 * receiving server may already have accepted the message. Conservative
 * default for anything unrecognized.
 */
export function classifyEmailError(err: unknown): 'DEFINITE_FAILURE' | 'UNCERTAIN' {
  const command = (err as { command?: string } | undefined)?.command;
  if (command === 'CONN' || command === 'AUTH' || command === 'MAIL' || command === 'RCPT') {
    return 'DEFINITE_FAILURE';
  }
  return 'UNCERTAIN';
}

/**
 * Functional Email Service
 * Priorities:
 * 1. Database Configuration (Admin > Integrations)
 * 2. Environment Variables (SMTP_HOST, etc.)
 * 3. Mock Fallback (Console Logs)
 */

export interface EmailRecipient {
    email: string;
    name: string;
}

export interface EmailTemplate {
    subject: string;
    htmlBody: string;
    textBody: string;
}

export interface SendEmailParams {
    to: EmailRecipient[];
    cc?: EmailRecipient[];
    subject: string;
    htmlBody: string;
    textBody?: string;
    attachments?: string[];
}

/**
 * Send email (Real implementation with DB + ENV fallback)
 */
export async function sendEmail(params: SendEmailParams): Promise<EmailLog> {
    const recipients = params.to.map(r => r.email).join(', ');
    const ccList = params.cc?.map(r => r.email).join(', ');

    // Enforce staging quarantine uniformly before touching any SMTP/API transport
    if (
        process.env.DISABLE_OUTBOUND_NOTIFICATIONS === 'true' ||
        process.env.MOCK_NOTIFICATIONS === 'true'
    ) {
        return {
            id: `email-${Date.now()}`,
            requestId: '',
            emailType: 'NOTIFICATION',
            recipients: params.to.map(r => r.email),
            cc: params.cc?.map(r => r.email),
            subject: params.subject,
            sentAt: new Date().toISOString(),
            status: 'MOCK_SENT',
            retryCount: 0,
        };
    }

    let transport: ReturnType<typeof nodemailer.createTransport> | null = null;
    let fromAddress = process.env.EMAIL_FROM || '"Fleet360" <noreply@fleet360.app>';

    // Try Database configuration first
    const dbConfig = await prisma.integrationConfig.findFirst({
        where: { type: 'EMAIL', isEnabled: true },
    }).catch(() => null);

    if (dbConfig && dbConfig.host && dbConfig.username) {
        const dbEncryption = (dbConfig.encryption || (dbConfig.port === '465' ? 'ssl' : 'tls')).trim();
        transport = nodemailer.createTransport({
            host: dbConfig.host,
            port: parseInt(dbConfig.port || '587', 10),
            secure: dbEncryption.toUpperCase() === 'SSL' || dbConfig.port === '465',
            auth: {
                user: dbConfig.username,
                pass: dbConfig.password || '',
            },
            ...smtpTlsOptions(dbConfig.host, dbEncryption),
        });
        fromAddress = `"${dbConfig.fromName || 'Fleet360'}" <${dbConfig.senderEmail || dbConfig.username}>`;
        console.log(`[EMAIL SERVICE] Using DATABASE configuration for: ${recipients}`);
    } else if (process.env.SMTP_HOST && process.env.SMTP_USER) {
        // Fallback to ENV configuration
        const envEncryption = (process.env.SMTP_ENCRYPTION || (process.env.SMTP_PORT === '465' ? 'ssl' : 'tls')).trim();
        transport = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port: parseInt(process.env.SMTP_PORT || '587', 10),
            secure: envEncryption.toUpperCase() === 'SSL' || process.env.SMTP_PORT === '465',
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS || '',
            },
            ...smtpTlsOptions(process.env.SMTP_HOST, envEncryption),
        });
        console.log(`[EMAIL SERVICE] Using ENVIRONMENT configuration for: ${recipients}`);
    }

    let status: EmailLog['status'] = transport ? 'SENT' : 'MOCK_SENT';
    let errorMessage: string | undefined;
    let errorClass: string | undefined;

    if (transport) {
        try {
            await transport.sendMail({
                from: fromAddress,
                to: recipients,
                cc: ccList,
                subject: params.subject,
                text: params.textBody || params.htmlBody.replace(/<[^>]*>/g, ''),
                html: params.htmlBody,
            });
            console.log(`[EMAIL SERVICE] REAL EMAIL SENT to: ${recipients}`);
        } catch (error) {
            // A failed real send must never be reported as SENT — callers
            // (notably the dunning consumer) rely on this to distinguish a
            // real failure from success.
            errorClass = classifyEmailError(error);
            status = errorClass === 'DEFINITE_FAILURE' ? 'FAILED' : 'UNCERTAIN';
            errorMessage = error instanceof Error ? error.message : String(error);
            console.error(`[EMAIL SERVICE] FAILED to send real email (${errorClass}):`, error);
        }
    } else {
        // Fallback to canonical platform email sender (Resend API / SendGrid / platform_settings SMTP)
        const platformRes = await sendPlatformEmail({
            to: params.to.map((r) => r.email),
            subject: params.subject,
            html: params.htmlBody,
            text: params.textBody,
        });
        if (platformRes.sent) {
            status = 'SENT';
            console.log(`[EMAIL SERVICE] PLATFORM EMAIL SENT (${platformRes.transport ?? 'platform'}) to: ${recipients}`);
        } else if (
            platformRes.reason === 'resend_error' ||
            platformRes.reason === 'sendgrid_error' ||
            platformRes.reason === 'smtp_error' ||
            platformRes.reason === 'network_error'
        ) {
            errorClass = platformRes.errorClass ?? 'UNCERTAIN';
            status = errorClass === 'DEFINITE_FAILURE' ? 'FAILED' : 'UNCERTAIN';
            errorMessage = platformRes.error ?? platformRes.reason;
            console.error(`[EMAIL SERVICE] FAILED via platform transport (${errorClass}):`, errorMessage);
        } else {
            // Mock fallback — for local development when no transport is configured at all.
            console.log(`[EMAIL SERVICE] MOCK EMAIL SENT to: ${recipients}`);
        }
    }

    return {
        id: `email-${Date.now()}`,
        requestId: '',
        emailType: 'NOTIFICATION',
        recipients: params.to.map(r => r.email),
        cc: params.cc?.map(r => r.email),
        subject: params.subject,
        sentAt: new Date().toISOString(),
        status,
        errorMessage,
        errorClass,
        retryCount: 0
    };
}

/**
 * Send RFQ email to garages
 */
export async function sendRFQEmail(
    request: EnhancedMaintenanceRequest,
    garageEmails: EmailRecipient[]
): Promise<EmailLog> {
    const subject = `Request for Quotation - ${request.id.toUpperCase()}`;

    const htmlBody = `
        <h2>Request for Quotation</h2>
        <p>Dear Garage Partner,</p>
        <p>We have a maintenance request that matches your expertise:</p>
        <ul>
            <li><strong>Request ID:</strong> ${request.id.toUpperCase()}</li>
            <li><strong>Maintenance Type:</strong> ${request.maintenanceType || 'N/A'}</li>
            <li><strong>Description:</strong> ${request.description}</li>
            <li><strong>Priority:</strong> ${request.priority || 'Medium'}</li>
        </ul>
        <p>Please submit your quotation at your earliest convenience.</p>
        <p>Best regards,<br/>Operations Team</p>
    `;

    return sendEmail({
        to: garageEmails,
        subject,
        htmlBody,
        textBody: htmlBody.replace(/<[^>]*>/g, '')
    });
}

/**
 * Send operations acknowledgment notification
 */
export async function sendOperationsAckNotification(
    request: EnhancedMaintenanceRequest
): Promise<EmailLog> {
    const maintenanceTeam: EmailRecipient[] = [
        { email: 'maintenance@company.com', name: 'Maintenance Team' }
    ];

    const subject = `New Request Pending Approval - ${request.id.toUpperCase()}`;

    const htmlBody = `
        <h2>New Maintenance Request Pending Your Approval</h2>
        <p>Dear Maintenance Team,</p>
        <p>A new maintenance request has been acknowledged by the Operations Team and requires your approval:</p>
        <ul>
            <li><strong>Request ID:</strong> ${request.id.toUpperCase()}</li>
            <li><strong>Maintenance Type:</strong> ${request.maintenanceType || 'N/A'}</li>
            <li><strong>Priority:</strong> ${request.priority || 'Medium'}</li>
            <li><strong>Description:</strong> ${request.description}</li>
        </ul>
        <p>Please review and approve/reject this request.</p>
        <p>Best regards,<br/>Operations Team</p>
    `;

    const emailLog = await sendEmail({
        to: maintenanceTeam,
        subject,
        htmlBody,
        textBody: htmlBody.replace(/<[^>]*>/g, '')
    });

    return { ...emailLog, requestId: request.id, emailType: 'NOTIFICATION' };
}

/**
 * Send estimation approval request to manager
 */
export async function sendEstimationApprovalEmail(
    request: EnhancedMaintenanceRequest,
    estimateCount: number
): Promise<EmailLog> {
    const managers: EmailRecipient[] = [
        { email: 'manager@company.com', name: 'Fleet Manager' }
    ];

    const subject = `Estimation Approval Required - ${request.id.toUpperCase()}`;

    const htmlBody = `
        <h2>Estimation Approval Required</h2>
        <p>Dear Manager,</p>
        <p>We have received ${estimateCount} quotation(s) for the following maintenance request:</p>
        <ul>
            <li><strong>Request ID:</strong> ${request.id.toUpperCase()}</li>
            <li><strong>Maintenance Type:</strong> ${request.maintenanceType || 'N/A'}</li>
            <li><strong>Description:</strong> ${request.description}</li>
        </ul>
        <p>Please review and approve the estimates.</p>
        <p>Best regards,<br/>Operations Team</p>
    `;

    const emailLog = await sendEmail({
        to: managers,
        subject,
        htmlBody,
        textBody: htmlBody.replace(/<[^>]*>/g, '')
    });

    return { ...emailLog, requestId: request.id, emailType: 'APPROVAL' };
}

/**
 * Send work order confirmation to garage
 */
export async function sendWorkOrderEmail(
    request: EnhancedMaintenanceRequest,
    garageName: string,
    garageEmail: string
): Promise<EmailLog> {
    const subject = `Work Order Confirmation - ${request.id.toUpperCase()}`;

    const htmlBody = `
        <h2>Work Order Confirmation</h2>
        <p>Dear ${garageName},</p>
        <p>Your quotation has been approved. Please proceed with the following work order:</p>
        <ul>
            <li><strong>Work Order Number:</strong> WO-${request.id.toUpperCase()}</li>
            <li><strong>Request ID:</strong> ${request.id.toUpperCase()}</li>
            <li><strong>Maintenance Type:</strong> ${request.maintenanceType || 'N/A'}</li>
            <li><strong>Description:</strong> ${request.description}</li>
        </ul>
        <p>Please confirm receipt and provide an estimated completion date.</p>
        <p>Best regards,<br/>Operations Team</p>
    `;

    const emailLog = await sendEmail({
        to: [{ email: garageEmail, name: garageName }],
        subject,
        htmlBody,
        textBody: htmlBody.replace(/<[^>]*>/g, '')
    });

    return { ...emailLog, requestId: request.id, emailType: 'WORK_ORDER' };
}

/**
 * Send driver assignment notification
 */
export async function sendDriverAssignmentEmail(
    request: EnhancedMaintenanceRequest,
    driverName: string,
    driverEmail: string,
    garageName: string
): Promise<EmailLog> {
    const subject = `Maintenance Assignment - ${request.id.toUpperCase()}`;

    const htmlBody = `
        <h2>Maintenance Assignment</h2>
        <p>Dear ${driverName},</p>
        <p>You have been assigned to deliver a vehicle for maintenance:</p>
        <ul>
            <li><strong>Request ID:</strong> ${request.id.toUpperCase()}</li>
            <li><strong>Garage:</strong> ${garageName}</li>
            <li><strong>Maintenance Type:</strong> ${request.maintenanceType || 'N/A'}</li>
        </ul>
        <p>Please coordinate with the garage for drop-off and pickup.</p>
        <p>Best regards,<br/>Operations Team</p>
    `;

    const emailLog = await sendEmail({
        to: [{ email: driverEmail, name: driverName }],
        subject,
        htmlBody,
        textBody: htmlBody.replace(/<[^>]*>/g, '')
    });

    return { ...emailLog, requestId: request.id, emailType: 'NOTIFICATION' };
}

/**
 * Send invoice reminder
 */
export async function sendInvoiceReminderEmail(
    request: EnhancedMaintenanceRequest
): Promise<EmailLog> {
    const operations: EmailRecipient[] = [
        { email: 'operations@company.com', name: 'Operations Team' }
    ];

    const subject = `Invoice Entry Required - ${request.id.toUpperCase()}`;

    const htmlBody = `
        <h2>Invoice Entry Required</h2>
        <p>Dear Operations Team,</p>
        <p>The following maintenance work has been completed and requires invoice entry:</p>
        <ul>
            <li><strong>Request ID:</strong> ${request.id.toUpperCase()}</li>
            <li><strong>Maintenance Type:</strong> ${request.maintenanceType || 'N/A'}</li>
        </ul>
        <p>Please enter the invoice details to close this job.</p>
        <p>Best regards,<br/>System</p>
    `;

    const emailLog = await sendEmail({
        to: operations,
        subject,
        htmlBody,
        textBody: htmlBody.replace(/<[^>]*>/g, '')
    });

    return { ...emailLog, requestId: request.id, emailType: 'REMINDER' };
}

/**
 * Send job closure notification
 */
export async function sendJobClosureEmail(
    request: EnhancedMaintenanceRequest
): Promise<EmailLog> {
    const stakeholders: EmailRecipient[] = [
        { email: 'operations@company.com', name: 'Operations Team' },
        { email: 'maintenance@company.com', name: 'Maintenance Team' },
        { email: 'manager@company.com', name: 'Fleet Manager' }
    ];

    const subject = `Job Closed - ${request.id.toUpperCase()}`;

    const htmlBody = `
        <h2>Job Completion Summary</h2>
        <p>Dear Team,</p>
        <p>The following maintenance job has been successfully completed and closed:</p>
        <ul>
            <li><strong>Request ID:</strong> ${request.id.toUpperCase()}</li>
            <li><strong>Maintenance Type:</strong> ${request.maintenanceType || 'N/A'}</li>
            <li><strong>Final Cost:</strong> AED ${request.actualCost?.toLocaleString() || 'N/A'}</li>
        </ul>
        <p>Thank you for your coordination.</p>
        <p>Best regards,<br/>System</p>
    `;

    const emailLog = await sendEmail({
        to: stakeholders,
        subject,
        htmlBody,
        textBody: htmlBody.replace(/<[^>]*>/g, '')
    });

    return { ...emailLog, requestId: request.id, emailType: 'CLOSURE' };
}

/**
 * Retry failed email
 */
export async function retryEmail(emailLog: EmailLog): Promise<EmailLog> {
    console.log(`[EMAIL SERVICE] Retrying email: ${emailLog.id}`);

    // Simulate retry
    await new Promise(resolve => setTimeout(resolve, 500));

    return {
        ...emailLog,
        sentAt: new Date().toISOString(),
        status: 'SENT',
        retryCount: emailLog.retryCount + 1,
        errorMessage: undefined
    };
}
