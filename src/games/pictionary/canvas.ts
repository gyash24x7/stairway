import * as Schema from "effect/Schema";


/**
 * The drawing's wire protocol. Both directions travel as JSON text frames over
 * one socket per open table, at `/api/pictionary/canvas?gameId=…`.
 *
 * None of this is game state, for the same reason the table chat is not: a
 * drawing is hundreds of small updates a turn and nobody needs it replayed.
 * What the game records is who drew, what the word was, and who got it — the
 * picture lives in memory on the server for as long as its turn lasts, so that
 * somebody who joins or reconnects halfway through sees what is already there.
 *
 * The unit is the Excalidraw element. The drawer sends only elements whose
 * `version` went up since they last sent them, and every receiver keeps the
 * newer copy of each — higher `version` wins, and on a tie the lower
 * `versionNonce` does, which is Excalidraw's own rule. Erasing and clearing are
 * not messages of their own: Excalidraw marks an element `isDeleted` and bumps
 * its version, and that travels like any other change.
 *
 * Every frame names the drawing it belongs to by `turn`, the game's count of
 * finished drawings. That is how the server keeps the last drawer's late strokes
 * off the next drawing, and how a client tells a snapshot of the drawing just
 * finished from one of the drawing that has just begun.
 */

/**
 * The most elements one drawing may hold. A freehand line is one element however
 * long it is, so this is a lot of drawing; it bounds what the server keeps per
 * table and what a late joiner is sent.
 */
export const MAX_SCENE_ELEMENTS = 2000;

/**
 * The largest frame the server will read. A long freehand stroke is a few
 * thousand points, which is the biggest single element there is.
 */
export const MAX_FRAME_LENGTH = 512 * 1024;

/**
 * The shapes a drawing may be made of. Text is not one of them — writing the
 * word is the one thing a drawer may not do — and neither are images or
 * embeds, which could carry it just as well. The board hides those tools, and
 * the server drops anything else that arrives regardless.
 */
export const DRAWABLE_TYPES: ReadonlyArray<string> = [
	"freedraw",
	"line",
	"arrow",
	"rectangle",
	"ellipse",
	"diamond"
];

/**
 * An Excalidraw element, as far as the relay cares: the fields it reconciles on,
 * and whatever else Excalidraw put there, passed through as is.
 */
export type CanvasElement = typeof CanvasElement.Type;
export const CanvasElement = Schema.StructWithRest(
	Schema.Struct( {
		id: Schema.String,
		type: Schema.String,
		version: Schema.Number,
		versionNonce: Schema.Number,
		isDeleted: Schema.optional( Schema.Boolean )
	} ),
	[ Schema.Record( Schema.String, Schema.Unknown ) ]
);

const Elements = Schema.Array( CanvasElement ).check( Schema.isMaxLength( MAX_SCENE_ELEMENTS ) );

/** Whether `incoming` should replace `current`, by Excalidraw's own rule. */
export const isNewer = ( incoming: CanvasElement, current: CanvasElement | undefined ) =>
	current === undefined
	|| incoming.version > current.version
	|| ( incoming.version === current.version && incoming.versionNonce < current.versionNonce );


// --- Client → server -------------------------------------------------------

/** Elements the drawer changed. Accepted only from the seat drawing `turn`. */
export const DrawEvent = Schema.TaggedStruct( "pictionary/canvas/Draw", {
	turn: Schema.Number,
	elements: Elements
} );

/** The client's answer to every `HeartbeatEvent`. */
export const PongEvent = Schema.TaggedStruct( "pictionary/canvas/Pong", {} );

export type ClientEvent = typeof ClientEvent.Type;
export const ClientEvent = Schema.Union( [ DrawEvent, PongEvent ] );

export const ClientEventJson = Schema.fromJsonString( ClientEvent );


// --- Server → client -------------------------------------------------------

/**
 * The first frame on every connection: the drawing as it stands. Its `turn` may
 * be one the client has already moved past — nobody has drawn on the new one
 * yet — and a client that sees that ignores it.
 */
export const SnapshotEvent = Schema.TaggedStruct( "pictionary/canvas/Snapshot", {
	turn: Schema.Number,
	elements: Elements
} );

/** Elements the drawer changed, relayed to everybody else at the table. */
export const ElementsEvent = Schema.TaggedStruct( "pictionary/canvas/Elements", {
	turn: Schema.Number,
	elements: Elements
} );

/** Keeps the line warm and lets the client tell a dead socket from a quiet one. */
export const HeartbeatEvent = Schema.TaggedStruct( "pictionary/canvas/Heartbeat", {} );

export type ServerEvent = typeof ServerEvent.Type;
export const ServerEvent = Schema.Union( [ SnapshotEvent, ElementsEvent, HeartbeatEvent ] );

export const ServerEventJson = Schema.fromJsonString( ServerEvent );
