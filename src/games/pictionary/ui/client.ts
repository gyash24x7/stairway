import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Atom from "effect/reactivity/Atom";
import * as AtomHttpApi from "effect/reactivity/AtomHttpApi";

import { PictionaryApi } from "@/games/pictionary/contract";
import { GameId } from "@/swish/schema";
import { withReconnect } from "@/swish/ui/live-view";


export class ApiClient extends AtomHttpApi.Service<ApiClient>()(
	"pictionary/ApiClient",
	{ api: PictionaryApi, httpClient: FetchHttpClient.layer }
) {}

/**
 * The game as this player is allowed to see it, kept live — the same single
 * subscription every game reads through; see `tictactoeLiveViewAtom`. Deduped on
 * `revision` so the window's clock moving still reaches the countdown.
 *
 * The drawing is not here. It arrives over the canvas socket (`ui/canvas.ts`),
 * keyed on the view's `turn`.
 */
export const pictionaryLiveViewAtom = Atom.family( ( gameId: string ) =>
	ApiClient.runtime.atom( withReconnect(
		Stream.unwrap( Effect.gen( function* () {
			const client = yield* ApiClient;
			return yield* client.pictionary.subscribe( {
				params: { gameId: GameId.make( gameId ) }
			} );
		} ) )
	).pipe(
		Stream.changesWith( ( a, b ) => a.runtime.revision === b.runtime.revision )
	) ) );

export const createGameAtom = ApiClient.mutation( "pictionary", "createGame" );
export const joinGameAtom = ApiClient.mutation( "pictionary", "joinGame" );
export const spectateGameAtom = ApiClient.mutation( "pictionary", "spectate" );
export const startGameAtom = ApiClient.mutation( "pictionary", "startGame" );
export const chooseAtom = ApiClient.mutation( "pictionary", "choose" );
export const guessAtom = ApiClient.mutation( "pictionary", "guess" );
export const autoPlayAtom = ApiClient.mutation( "pictionary", "autoPlay" );
export const rematchAtom = ApiClient.mutation( "pictionary", "rematch" );
