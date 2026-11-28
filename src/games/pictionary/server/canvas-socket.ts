import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Socket from "effect/socket/Socket";

import type { User } from "@/auth/schema";
import { SESSION_COOKIE, SessionService } from "@/auth/server/sessions";
import {
	ClientEventJson,
	HeartbeatEvent,
	MAX_FRAME_LENGTH,
	ServerEventJson
} from "@/games/pictionary/canvas";
import { CanvasRooms } from "@/games/pictionary/server/canvas-rooms";
import { PictionaryEngine } from "@/games/pictionary/server/engine";
import { GameId } from "@/swish/schema";
import { CLIENT_SILENCE_LIMIT, HEARTBEAT_INTERVAL } from "@/world/server/socket";


const encode = Schema.encodeSync( ServerEventJson );
const decode = Schema.decodeUnknownOption( ClientEventJson );

const asSwishUser = ( user: User ) => ( { id: user.id, name: user.name, avatar: user.avatar } );

/**
 * `GET /api/pictionary/canvas?gameId=…`: one table's drawing.
 *
 * Built the way the chat socket is — the session checked once at the upgrade,
 * frames that fail to decode dropped, a heartbeat out and a silence watchdog
 * in — and for the same reason it is a router route: `HttpApi` cannot describe
 * a socket.
 *
 * Anybody the game knows may watch: a seat or a spectator. Who may *draw* is
 * asked of the game itself, through `getView` as the caller, the first time a
 * connection sends strokes for a drawing — the drawer is whoever the view says
 * is drawing that `turn`, while the drawing is under way. The answer is kept for
 * the rest of that turn, so the entity is asked once per drawing rather than
 * once per stroke, and a frame for any other turn asks again. Refused frames are
 * dropped without a word: the only client that sends them is one that has not
 * yet seen the view move on.
 */
export const PictionaryCanvasRoute = Layer.effectDiscard( Effect.gen( function* () {
	const router = yield* HttpRouter.HttpRouter;
	const sessions = yield* SessionService;
	const engine = yield* PictionaryEngine;
	const rooms = yield* CanvasRooms;

	yield* router.add( "GET", "/api/pictionary/canvas", Effect.gen( function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const gameId = new URL( request.url, "http://localhost" ).searchParams.get( "gameId" ) ?? "";
		if ( gameId === "" ) {
			return HttpServerResponse.empty( { status: 404 } );
		}

		const user = yield* sessions.loadByToken( request.cookies[ SESSION_COOKIE ] ?? "" );
		if ( Option.isNone( user ) ) {
			return HttpServerResponse.empty( { status: 401 } );
		}

		const ref = { gameId: GameId.make( gameId ) };
		const me = asSwishUser( user.value );

		const role = yield* engine.membership( ref )( me ).pipe(
			Effect.map( ( { role } ) => role ),
			Effect.catch( () => Effect.succeed( "none" as const ) )
		);
		if ( role === "none" ) {
			return HttpServerResponse.empty( { status: 403 } );
		}

		/** Whether this user is the one drawing `turn`, as the game sees it right now. */
		const isDrawing = ( turn: number ) => engine.getView( ref )( me ).pipe(
			Effect.map( ( { view } ) => view.phase ===
				"drawing" &&
				view.turn ===
				turn &&
				view.drawer ===
				me.id ),
			Effect.catch( () => Effect.succeed( false ) )
		);

		const socket = yield* Effect.orDie( request.upgrade );

		yield* Effect.scoped( Effect.gen( function* () {
			const writer = yield* socket.writer;
			const send = ( event: Parameters<typeof encode>[ 0 ] ) => writer.write( encode( event ) );

			const { connId, inbox } = yield* rooms.join( gameId );

			yield* Queue.take( inbox ).pipe(
				Effect.flatMap( send ),
				Effect.forever,
				Effect.forkScoped
			);
			yield* send( HeartbeatEvent.make( {} ) ).pipe(
				Effect.repeat( Schedule.spaced( HEARTBEAT_INTERVAL ) ),
				Effect.delay( HEARTBEAT_INTERVAL ),
				Effect.forkScoped
			);

			const pull = yield* Socket.readerString( socket );
			let lastHeardAt = yield* Clock.currentTimeMillis;
			let drawingTurn: number | undefined = undefined;

			const read = Effect.gen( function* () {
				while ( true ) {
					const frames = yield* pull;
					lastHeardAt = yield* Clock.currentTimeMillis;
					for ( const frame of frames ) {
						if ( frame.length > MAX_FRAME_LENGTH ) {
							continue;
						}

						const message = decode( frame );
						if ( Option.isNone( message ) || message.value._tag !== "pictionary/canvas/Draw" ) {
							continue;
						}

						const { turn, elements } = message.value;
						if ( drawingTurn !== turn ) {
							if ( !( yield* isDrawing( turn ) ) ) {
								continue;
							}
							drawingTurn = turn;
						}

						yield* rooms.draw( gameId, connId, turn, elements );
					}
				}
			} );

			const watch = Effect.gen( function* () {
				while ( true ) {
					yield* Effect.sleep( HEARTBEAT_INTERVAL );
					const now = yield* Clock.currentTimeMillis;
					if ( now - lastHeardAt > Duration.toMillis( CLIENT_SILENCE_LIMIT ) ) {
						yield* Effect.logDebug( "pictionary canvas silent, dropping", connId );
						return;
					}
				}
			} );

			yield* Effect.raceFirst( read, watch );
		} ) ).pipe(
			Effect.catchReason( "SocketError", "SocketCloseError", () => Effect.void ),
			Effect.catch( error => Effect.logDebug( "pictionary canvas ended", error ) )
		);

		return HttpServerResponse.empty();
	} ) );
} ) );
