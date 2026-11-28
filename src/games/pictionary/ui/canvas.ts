import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { useEffect, useState } from "react";

import type { CanvasElement, ClientEvent, ServerEvent } from "@/games/pictionary/canvas";
import { ClientEventJson, DrawEvent, PongEvent, ServerEventJson } from "@/games/pictionary/canvas";


const decode = Schema.decodeUnknownOption( ServerEventJson );
const encode = Schema.encodeSync( ClientEventJson );

/** The chat socket's backoff and watchdog, so both sockets behave alike. */
const RECONNECT_FIRST = 500;
const RECONNECT_CAP = 10_000;
const SILENCE_LIMIT = 30_000;
const WATCHDOG_EVERY = 5_000;

/**
 * What a listener is told about each batch of elements.
 * - turn: The drawing they belong to
 * - elements: The newer copies, to be reconciled into the scene
 * - snapshot: Whether this is the scene as it stood when the socket (re)opened,
 * 		rather than a change. The drawer answers one by sending the whole scene
 * 		back, which is how a server that restarted mid-drawing gets it again
 */
export type CanvasListener = (
	turn: number,
	elements: ReadonlyArray<CanvasElement>,
	snapshot: boolean
) => void;

/**
 * One open connection to a table's drawing.
 *
 * A smaller cousin of `ChatConnection`: the same watchdog and backoff, but no
 * state of its own to render. Elements are handed to whoever is listening —
 * the board — which keeps them in Excalidraw's own scene. Unlike the chat it
 * keeps retrying for as long as the page is open, since a board that has given
 * up looks exactly like a drawer who has stopped drawing.
 */
export class CanvasConnection {
	private readonly listeners = new Set<CanvasListener>();
	private socket: WebSocket | undefined;
	private closed = false;
	private retryTimer: ReturnType<typeof setTimeout> | undefined;
	private retryDelay = RECONNECT_FIRST;
	private lastFrameAt = 0;
	private watchdog: ReturnType<typeof setInterval> | undefined;

	constructor( private readonly url: string ) {
		this.open();
	}

	readonly onElements = ( listener: CanvasListener ) => {
		this.listeners.add( listener );
		return () => {
			this.listeners.delete( listener );
		};
	};

	readonly draw = ( turn: number, elements: ReadonlyArray<CanvasElement> ) => {
		if ( elements.length > 0 ) {
			this.send( DrawEvent.make( { turn, elements } ) );
		}
	};

	readonly close = () => {
		this.closed = true;
		clearTimeout( this.retryTimer );
		clearInterval( this.watchdog );
		this.socket?.close();
		this.socket = undefined;
	};

	private open() {
		const socket = new WebSocket( this.url );
		this.socket = socket;
		this.lastFrameAt = Date.now();

		clearInterval( this.watchdog );
		this.watchdog = setInterval( () => {
			if ( this.socket === socket && Date.now() - this.lastFrameAt > SILENCE_LIMIT ) {
				clearInterval( this.watchdog );
				this.socket = undefined;
				socket.close();
				this.retry();
			}
		}, WATCHDOG_EVERY );

		socket.addEventListener( "message", message => {
			this.lastFrameAt = Date.now();
			const event = decode( message.data );
			if ( Option.isSome( event ) ) {
				this.receive( event.value );
			}
		} );

		socket.addEventListener( "close", () => {
			if ( this.socket === socket ) {
				this.retry();
			}
		} );
	}

	private retry() {
		if ( this.closed ) {
			return;
		}

		const delay = this.retryDelay * ( 0.8 + Math.random() * 0.4 );
		this.retryDelay = Math.min( this.retryDelay * 2, RECONNECT_CAP );
		this.retryTimer = setTimeout( () => this.open(), delay );
	}

	private send( message: ClientEvent ) {
		if ( this.socket?.readyState === WebSocket.OPEN ) {
			this.socket.send( encode( message ) );
		}
	}

	private receive( event: ServerEvent ) {
		switch ( event._tag ) {
			case "pictionary/canvas/Snapshot":
				this.retryDelay = RECONNECT_FIRST;
				for ( const listener of this.listeners ) {
					listener( event.turn, event.elements, true );
				}
				return;

			case "pictionary/canvas/Elements":
				for ( const listener of this.listeners ) {
					listener( event.turn, event.elements, false );
				}
				return;

			case "pictionary/canvas/Heartbeat":
				this.send( PongEvent.make( {} ) );
				return;
		}
	}
}

const socketUrl = ( gameId: string ) => {
	const scheme = window.location.protocol === "https:" ? "wss" : "ws";
	const query = new URLSearchParams( { gameId } );
	return `${ scheme }://${ window.location.host }/api/pictionary/canvas?${ query.toString() }`;
};

/** Opens the drawing for one table, and closes it on unmount or when the table changes. */
export function useCanvasConnection( gameId: string ) {
	const [ connection, setConnection ] = useState<CanvasConnection>();

	useEffect( () => {
		const next = new CanvasConnection( socketUrl( gameId ) );
		setConnection( next );
		return () => {
			next.close();
			setConnection( undefined );
		};
	}, [ gameId ] );

	return connection;
}
