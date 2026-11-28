import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";

import { assert, describe, it } from "@effect/vitest";

import type { CanvasElement, ServerEvent } from "@/games/pictionary/canvas";
import { isNewer, MAX_SCENE_ELEMENTS } from "@/games/pictionary/canvas";
import { CanvasRooms, CanvasRoomsLive } from "@/games/pictionary/server/canvas-rooms";


const GAME = "game-1";

const stroke = (
	id: string,
	version: number,
	extra: Partial<CanvasElement> = {}
): CanvasElement => ( {
	id,
	type: "freedraw",
	version,
	versionNonce: 1,
	...extra
} );

const drain = ( inbox: Queue.Dequeue<ServerEvent> ): Effect.Effect<Array<ServerEvent>> => Queue.clear(
	inbox );

/** The ids and versions a batch of events carried, in order. */
const carried = ( events: ReadonlyArray<ServerEvent> ) => events.flatMap( event =>
	event._tag === "pictionary/canvas/Heartbeat"
		? []
		: event.elements.map( element => `${ element.id }@${ element.version }` ) );

const run = <A, E>( effect: Effect.Effect<A, E, CanvasRooms | Scope.Scope> ) =>
	effect.pipe( Effect.scoped, Effect.provide( CanvasRoomsLive ) );


describe( "pictionary canvas", () => {

	describe( "reconciling", () => {

		it( "takes the higher version, and the lower nonce on a tie", () => {
			assert.isTrue( isNewer( stroke( "a", 2 ), stroke( "a", 1 ) ) );
			assert.isFalse( isNewer( stroke( "a", 1 ), stroke( "a", 2 ) ) );
			assert.isTrue( isNewer(
				stroke( "a", 1, { versionNonce: 0 } ),
				stroke( "a", 1, { versionNonce: 5 } )
			) );
			assert.isFalse( isNewer( stroke( "a", 1 ), stroke( "a", 1 ) ) );
			assert.isTrue( isNewer( stroke( "a", 1 ), undefined ) );
		} );
	} );

	describe( "rooms", () => {

		it.effect( "relays strokes to everybody but the drawer", () => run( Effect.gen( function* () {
			const rooms = yield* CanvasRooms;
			const drawer = yield* rooms.join( GAME );
			const watcher = yield* rooms.join( GAME );
			yield* drain( drawer.inbox );
			yield* drain( watcher.inbox );

			yield* rooms.draw( GAME, drawer.connId, 0, [ stroke( "a", 1 ) ] );

			assert.deepStrictEqual( carried( yield* drain( watcher.inbox ) ), [ "a@1" ] );
			assert.deepStrictEqual( yield* drain( drawer.inbox ), [] );
		} ) ) );

		it.effect( "sends a late joiner the drawing so far", () => run( Effect.gen( function* () {
			const rooms = yield* CanvasRooms;
			const drawer = yield* rooms.join( GAME );
			yield* rooms.draw( GAME, drawer.connId, 0, [ stroke( "a", 1 ), stroke( "b", 1 ) ] );
			yield* rooms.draw( GAME, drawer.connId, 0, [ stroke( "a", 3 ) ] );

			const late = yield* rooms.join( GAME );
			const [ snapshot ] = yield* drain( late.inbox );
			assert.strictEqual( snapshot?._tag, "pictionary/canvas/Snapshot" );
			assert.deepStrictEqual( carried( [ snapshot! ] ), [ "a@3", "b@1" ] );
		} ) ) );

		it.effect( "drops a stale copy of a stroke", () => run( Effect.gen( function* () {
			const rooms = yield* CanvasRooms;
			const drawer = yield* rooms.join( GAME );
			const watcher = yield* rooms.join( GAME );
			yield* rooms.draw( GAME, drawer.connId, 0, [ stroke( "a", 3 ) ] );
			yield* drain( watcher.inbox );

			yield* rooms.draw( GAME, drawer.connId, 0, [ stroke( "a", 2 ) ] );
			assert.deepStrictEqual( yield* drain( watcher.inbox ), [] );
		} ) ) );

		it.effect(
			"drops anything that is not a drawing — text above all",
			() => run( Effect.gen( function* () {
				const rooms = yield* CanvasRooms;
				const drawer = yield* rooms.join( GAME );
				const watcher = yield* rooms.join( GAME );
				yield* drain( watcher.inbox );

				yield* rooms.draw( GAME, drawer.connId, 0, [
					stroke( "t", 1, { type: "text" } ),
					stroke( "i", 1, { type: "image" } ),
					stroke( "a", 1 )
				] );
				assert.deepStrictEqual( carried( yield* drain( watcher.inbox ) ), [ "a@1" ] );
			} ) )
		);

		it.effect(
			"starts a fresh drawing on a newer turn, and ignores the last one's stragglers",
			() => run( Effect.gen( function* () {
				const rooms = yield* CanvasRooms;
				const drawer = yield* rooms.join( GAME );
				yield* rooms.draw( GAME, drawer.connId, 0, [ stroke( "old", 1 ) ] );
				yield* rooms.draw( GAME, drawer.connId, 1, [ stroke( "new", 1 ) ] );
				yield* rooms.draw( GAME, drawer.connId, 0, [ stroke( "late", 1 ) ] );

				const late = yield* rooms.join( GAME );
				const [ snapshot ] = yield* drain( late.inbox );
				assert.strictEqual( snapshot?._tag === "pictionary/canvas/Snapshot" && snapshot.turn, 1 );
				assert.deepStrictEqual( carried( [ snapshot! ] ), [ "new@1" ] );
			} ) )
		);

		it.effect( "keeps tables apart", () => run( Effect.gen( function* () {
			const rooms = yield* CanvasRooms;
			const drawer = yield* rooms.join( GAME );
			const elsewhere = yield* rooms.join( "game-2" );
			yield* drain( elsewhere.inbox );

			yield* rooms.draw( GAME, drawer.connId, 0, [ stroke( "a", 1 ) ] );
			assert.deepStrictEqual( yield* drain( elsewhere.inbox ), [] );
		} ) ) );

		it.effect(
			"stops taking new strokes once the drawing is full",
			() => run( Effect.gen( function* () {
				const rooms = yield* CanvasRooms;
				const drawer = yield* rooms.join( GAME );
				const full = Array.from(
					{ length: MAX_SCENE_ELEMENTS },
					( _, i ) => stroke( `s${ i }`, 1 )
				);
				yield* rooms.draw( GAME, drawer.connId, 0, full );

				const watcher = yield* rooms.join( GAME );
				yield* drain( watcher.inbox );
				yield* rooms.draw( GAME, drawer.connId, 0, [ stroke( "extra", 1 ), stroke( "s0", 2 ) ] );

				// A new element is refused, but a change to one already there still goes.
				assert.deepStrictEqual( carried( yield* drain( watcher.inbox ) ), [ "s0@2" ] );
			} ) )
		);
	} );
} );
