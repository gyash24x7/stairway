import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as SynchronizedRef from "effect/SynchronizedRef";

import type { CanvasElement, ServerEvent } from "@/games/pictionary/canvas";
import {
	DRAWABLE_TYPES,
	ElementsEvent,
	isNewer,
	MAX_SCENE_ELEMENTS,
	SnapshotEvent
} from "@/games/pictionary/canvas";


/** As on the chat: a connection this far behind is dead and about to be dropped. */
const INBOX_CAPACITY = 256;

type Room = {
	/** The drawing the scene belongs to. */
	turn: number;
	/** The scene, one entry per element id, each the newest copy seen. */
	readonly scene: Map<string, CanvasElement>;
	readonly members: Map<string, Queue.Queue<ServerEvent>>;
};

type Delivery = readonly [ Queue.Queue<ServerEvent>, ServerEvent ];

/**
 * Each open table's drawing, and who is looking at it.
 *
 * Kept in memory and nowhere else, like the chat's rooms: a restart drops every
 * socket, each client reconnects, and what is lost is a picture that was only
 * ever going to last until the end of its turn.
 *
 * It does not decide who may draw. The socket asks the game that before handing
 * a frame over, and this takes its word for it; what it does guard is the order
 * of drawings. A frame for a newer `turn` wipes the scene and starts the next
 * picture, and a frame for an older one is dropped, so a stroke the last drawer
 * finished after their time ran out cannot land on somebody else's drawing.
 *
 * Every change runs through one `SynchronizedRef` and is delivered before the
 * next starts, as in `ChatRooms`, so every client sees the changes in the order
 * the scene took them. The maps inside are mutated in place: nothing reads them
 * outside that lock, and copying a two-thousand-element scene for every stroke
 * would buy nothing.
 */
export class CanvasRooms extends Context.Service<CanvasRooms, {
	/** Adds a connection to `gameId`'s room, with the scene as it stands. Leaves with the scope. */
	readonly join: ( gameId: string ) => Effect.Effect<{
		readonly connId: string;
		readonly inbox: Queue.Dequeue<ServerEvent>;
	}, never, Scope.Scope>;
	/** Folds the drawer's changes into the scene and relays them to everybody else. */
	readonly draw: (
		gameId: string,
		connId: string,
		turn: number,
		elements: ReadonlyArray<CanvasElement>
	) => Effect.Effect<void>;
}>()( "pictionary/CanvasRooms" ) {}

export const CanvasRoomsLive = Layer.effect(
	CanvasRooms,
	Effect.gen( function* () {
		const state = yield* SynchronizedRef.make( new Map<string, Room>() );
		const counter = yield* Ref.make( 0 );

		const commit = <A>( f: ( rooms: Map<string, Room> ) => readonly [ A, ReadonlyArray<Delivery> ] ) =>
			SynchronizedRef.modifyEffect( state, rooms => {
				const [ result, deliveries ] = f( rooms );
				return Effect.forEach(
					deliveries,
					( [ inbox, event ] ) => Queue.offer( inbox, event ),
					{ discard: true }
				).pipe( Effect.as( [ result, rooms ] as const ) );
			} );

		const leave = ( gameId: string, connId: string ) => commit( rooms => {
			const room = rooms.get( gameId );
			room?.members.delete( connId );
			if ( room?.members.size === 0 ) {
				rooms.delete( gameId );
			}
			return [ undefined, [] ] as const;
		} );

		const join = Effect.fnUntraced( function* ( gameId: string ) {
			const inbox = yield* Queue.sliding<ServerEvent>( INBOX_CAPACITY );
			const connId = `c${ yield* Ref.updateAndGet( counter, n => n + 1 ) }`;

			yield* commit( rooms => {
				const room = rooms.get( gameId ) ?? { turn: -1, scene: new Map(), members: new Map() };
				rooms.set( gameId, room );
				room.members.set( connId, inbox );
				const snapshot = SnapshotEvent.make( {
					turn: room.turn,
					elements: [ ...room.scene.values() ]
				} );
				return [ undefined, [ [ inbox, snapshot ] ] ] as const;
			} );

			yield* Effect.addFinalizer( () => leave( gameId, connId ).pipe(
				Effect.andThen( Queue.shutdown( inbox ) )
			) );

			return { connId, inbox };
		} );

		const draw = (
			gameId: string,
			connId: string,
			turn: number,
			elements: ReadonlyArray<CanvasElement>
		) =>
			commit( rooms => {
				const room = rooms.get( gameId );
				if ( !room || turn < room.turn ) {
					return [ undefined, [] ] as const;
				}

				if ( turn > room.turn ) {
					room.turn = turn;
					room.scene.clear();
				}

				const accepted: Array<CanvasElement> = [];
				for ( const element of elements ) {
					if ( !DRAWABLE_TYPES.includes( element.type ) ) {
						continue;
					}

					const current = room.scene.get( element.id );
					if ( !current && room.scene.size >= MAX_SCENE_ELEMENTS ) {
						continue;
					}

					if ( isNewer( element, current ) ) {
						room.scene.set( element.id, element );
						accepted.push( element );
					}
				}

				if ( accepted.length === 0 ) {
					return [ undefined, [] ] as const;
				}

				const event = ElementsEvent.make( { turn, elements: accepted } );
				const deliveries = [ ...room.members ]
					.filter( ( [ id ] ) => id !== connId )
					.map( ( [ , inbox ] ) => [ inbox, event ] as const );
				return [ undefined, deliveries ] as const;
			} );

		return CanvasRooms.of( { join, draw } );
	} )
);
