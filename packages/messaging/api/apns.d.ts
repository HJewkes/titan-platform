import { S as SendError } from '../contract.js';
import { ClientHttp2Session } from 'node:http2';

type SharedKind = "unreachable" | "indeterminate" | "unauthorized" | "rejected" | "rate-limited" | "unknown";
/**
 * `gone` means the device address is dead for this host and topic: stop sending
 * to it. The other kinds keep the meaning they have on `SendError`.
 */
type ApnsError = Extract<SendError, {
    kind: SharedKind;
}> | {
    kind: "gone";
    status: number;
    message: string;
};
type ApnsResult = {
    ok: true;
    apnsId?: string;
} | {
    ok: false;
    error: ApnsError;
};

declare const ORIGINS: {
    readonly production: "https://api.push.apple.com";
    readonly sandbox: "https://api.sandbox.push.apple.com";
};
type ApnsEnvironment = keyof typeof ORIGINS;
interface ApnsConfig {
    /** Which Apple host to call. A device token works on only the one its build was signed for. */
    environment: ApnsEnvironment;
    teamId: string;
    keyId: string;
    /** The PEM text of the `.p8` push key; this package reads no file. */
    privateKey: string;
    /** The app's bundle id, sent as `apns-topic`. */
    topic: string;
    timeoutMs?: number;
    now?: () => number;
    connect?: (origin: string) => ClientHttp2Session;
}
interface ApnsPush {
    deviceToken: string;
    /** Sent as JSON, with nothing added. */
    payload: Record<string, unknown>;
    /** A later push with the same id replaces this one on the device; at most 64 bytes. */
    collapseId?: string;
    /** When Apple stops trying to deliver, in epoch milliseconds. */
    expiresAtMs?: number;
}
/** Sends alert pushes to Apple over one HTTP/2 connection. It retries nothing. */
declare class ApnsSender {
    #private;
    constructor(config: ApnsConfig);
    send(push: ApnsPush): Promise<ApnsResult>;
    /** Closes the connection once its requests finish; a later send opens a new one. */
    close(): void;
}

export { type ApnsConfig, type ApnsEnvironment, type ApnsError, type ApnsPush, type ApnsResult, ApnsSender };

// ./dist/contract.d.ts
/**
 * The transport seam. Everything downstream of it (schedulers, protocol state
 * machines, composers) depends on this file and never on a vendor SDK.
 */
/** `data` comes back verbatim when the button is tapped; its format is the consumer's. */
interface Button {
    label: string;
    data: string;
    /** Rendered only by a channel whose `buttonStates` is true; elsewhere it is ignored. */
    state?: "disabled";
    style?: "primary" | "success" | "danger";
}
type ButtonRow = Button[];
/** The address iMessage routes to: a phone number or an email. */
interface SendInput {
    handle: string;
    text: string;
    /** Channel-neutral rows of tappable buttons; a transport without them ignores this. */
    buttons?: ButtonRow[];
}
/**
 * Why a send did not happen. `no-chat` is its own case because iMessage cannot
 * open a conversation from an API call: a human has to send the first message.
 * `too-long` is its own case so a composer can split rather than retry.
 * `unreachable` means the request provably never left, so a retry cannot
 * duplicate it; `indeterminate` means it may have been delivered, so a retry can.
 * `rate-limited` is its own case so a consumer backs off instead of re-deriving
 * "status 429 means retry"; `retryAfterSeconds` is absent when the server named
 * no wait, and the package never invents one.
 */
type SendError = {
    kind: "unreachable";
    message: string;
} | {
    kind: "indeterminate";
    message: string;
} | {
    kind: "unauthorized";
    message: string;
} | {
    kind: "no-chat";
    handle: string;
    message: string;
} | {
    kind: "too-long";
    limit: number;
    length: number;
    message: string;
} | {
    kind: "rejected";
    status: number;
    message: string;
} | {
    kind: "rate-limited";
    retryAfterSeconds?: number;
    message: string;
} | {
    kind: "bad-buttons";
    message: string;
} | {
    kind: "unknown";
    message: string;
};
type ChannelId = "telegram" | "imessage" | "mock";
/**
 * Plain JSON. A product stores it as is and hands it back for an edit or a
 * reaction. It holds the resolved chat because a Telegram `messageId` is only
 * unique within one chat, so the pair is the identity and the key a message
 * store should use.
 */
interface MessageRef {
    channel: ChannelId;
    chat: string;
    messageId: string;
    threadId?: string;
}
/**
 * `ok: true` means the server accepted the message for sending. There is no
 * delivered or read signal: those need the Private API, which is out of scope.
 * `ref` is absent when the server accepted the message without naming it.
 */
type SendResult = {
    ok: true;
    /** @deprecated Use `ref`. A bare id cannot address a Telegram message. */
    messageGuid?: string;
    ref?: MessageRef;
} | {
    ok: false;
    error: SendError;
};
interface MessageTransport {
    send(input: SendInput): Promise<SendResult>;
}
declare function sendFailed(error: SendError): SendResult;
/** The strongest signal the channel can ever report back about a sent message. */
type DeliveryCeiling = "accepted" | "delivered" | "read";
/**
 * A static answer to "can this channel ever do this", so a caller picks a
 * degrade path before it calls. It never promises one call will succeed: a flag
 * is true only when the shipped adapter implements the thing today.
 */
interface ChannelCapabilities {
    channel: ChannelId;
    maxTextLength?: number;
    /** Whether the bot can open a conversation with no prior message from the person. */
    canInitiate: boolean;
    deliveryCeiling: DeliveryCeiling;
    buttons: boolean;
    buttonStates: boolean;
    edits: boolean;
    reactions: boolean;
    chatActions: boolean;
    drafts: boolean;
    draftStreaming: boolean;
    threads: boolean;
    /** Whether `sendVoice` and `sendPhoto` can deliver; false means both answer `unsupported`. */
    media: boolean;
}
/**
 * `unsupported` sits outside `SendError` so an exhaustive switch over send
 * failures breaks once for `rate-limited` and not twice.
 */
type InteractionError = SendError | {
    kind: "unsupported";
    capability: keyof ChannelCapabilities;
    message: string;
} | {
    kind: "message-gone";
    message: string;
};
/** `changed: false` is success: the message already read the way the caller asked for. */
type InteractionResult = {
    ok: true;
    changed: boolean;
} | {
    ok: false;
    error: InteractionError;
};
interface EditInput {
    ref: MessageRef;
    text?: string;
    buttons?: ButtonRow[] | "remove";
}
/**
 * Bytes, not a URL or a path, so the same call runs in a Worker with no
 * filesystem. `fileName` and `mimeType` label the upload; a channel picks a
 * default when they are absent.
 */
interface MediaFile {
    bytes: Uint8Array;
    fileName?: string;
    mimeType?: string;
}
interface VoiceInput {
    handle: string;
    audio: MediaFile;
}
interface PhotoInput {
    handle: string;
    image: MediaFile;
    caption?: string;
}
/**
 * A media send fails with an `InteractionError` rather than a `SendError`,
 * because a channel without media answers `unsupported` before it calls.
 */
type MediaSendResult = {
    ok: true;
    ref?: MessageRef;
} | {
    ok: false;
    error: InteractionError;
};
/**
 * The acknowledgement half of a channel, kept apart from `MessageTransport` so
 * a consumer's own one-method fake still satisfies the send contract. No method
 * here ever throws.
 */
interface InteractiveTransport extends MessageTransport {
    readonly capabilities: ChannelCapabilities;
    react(input: {
        to: MessageRef;
        emoji: string | null;
    }): Promise<InteractionResult>;
    chatAction(input: {
        handle: string;
        action: "typing";
        threadId?: string;
    }): Promise<InteractionResult>;
    edit(input: EditInput): Promise<InteractionResult>;
    answerAction(input: {
        actionId: string;
        toast?: string;
    }): Promise<InteractionResult>;
    sendVoice(input: VoiceInput): Promise<MediaSendResult>;
    sendPhoto(input: PhotoInput): Promise<MediaSendResult>;
}
/** Injected time, so a keep-alive loop is testable without a real wait. */
interface Scheduler {
    now(): number;
    sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export { type ButtonRow as B, type ChannelCapabilities as C, type DeliveryCeiling as D, type EditInput as E, type InteractiveTransport as I, type MediaSendResult as M, type PhotoInput as P, type SendError as S, type VoiceInput as V, type InteractionResult as a, type SendInput as b, type SendResult as c, type Scheduler as d, type MessageRef as e, type MediaFile as f, type InteractionError as g, type Button as h, type ChannelId as i, type MessageTransport as j, sendFailed as s };
