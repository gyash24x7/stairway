import * as Effect from "effect/Effect";

import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { AuthContext } from "@/auth/contract";
import { ChatRooms, roomKey } from "@/chat/server/rooms";
import { PictionaryApi } from "@/games/pictionary/contract";
import { PICTIONARY_MISS } from "@/games/pictionary/schema";
import { PictionaryEngine } from "@/games/pictionary/server/engine";
import { withAuth } from "@/swish/utils";


export const PictionaryApiLive = HttpApiBuilder.group(
	PictionaryApi,
	"pictionary",
	Effect.fn( function* ( handlers ) {
		const engine = yield* PictionaryEngine;
		const chat = yield* ChatRooms;

		return handlers
			.handle( "createGame", ( { payload } ) => withAuth( engine.createGame( payload ) ) )
			.handle( "joinGame", ( { params } ) => withAuth( engine.joinGame( params ) ) )
			.handle( "spectate", ( { params } ) => withAuth( engine.spectate( params ) ) )
			.handle( "startGame", ( { params } ) => withAuth( engine.startGame( params ) ) )
			.handle( "autoPlay", args => withAuth( engine.autoPlay( args.params, args.payload ) ) )
			.handle( "rematch", args => withAuth( engine.rematch( args.params, args.payload ) ) )
			.handle( "getView", ( { params } ) => withAuth( engine.getView( params ) ) )
			.handle( "subscribe", args => Effect.map( AuthContext, engine.subscribe( args.params ) ) )
			.handle( "choose", args => withAuth(
				engine.submitMove( "choose", args.params, args.payload )
			) )

			// A wrong guess is refused by the engine and commits nothing, but the
			// table should still see it, the way it would hear it shouted across the
			// room. So a miss — and only a miss: never a near one, which would give
			// the word away, and never the right one — is posted to the table's chat
			// as the guesser. Done here, after the engine has judged it, so a client
			// cannot put words in the feed that were never guessed.
			.handle( "guess", args => withAuth(
				engine.submitMove( "guess", args.params, args.payload )
			).pipe(
				Effect.tapError( error => error._tag ===
				"swish/InvalidMove" &&
				error.reason ===
				PICTIONARY_MISS
					? Effect.flatMap( AuthContext, user => chat.post(
						roomKey( "pictionary", args.params.gameId ),
						user,
						args.payload.text
					) )
					: Effect.void )
			) );
	} )
);
