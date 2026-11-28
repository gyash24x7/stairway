import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import { AuthMiddleware } from "@/auth/contract";
import {
	ChooseInput,
	GuessInput,
	PictionaryConfig,
	PictionaryCreateInput,
	PictionaryView
} from "@/games/pictionary/schema";
import {
	AutoPlayApiEndpoint,
	CreateGameApiEndpoint,
	GetViewApiEndpoint,
	JoinGameApiEndpoint,
	MoveApiEndpoint,
	RematchApiEndpoint,
	RespondApiEndpoint,
	SpectateApiEndpoint,
	StartGameApiEndpoint,
	SubscribeApiEndpoint
} from "@/swish/endpoints";


// --- Pictionary Endpoints --------------------------------------------------

/**
 * Fewer endpoints than the other games, on purpose:
 * - no bots: a bot can neither draw nor read a drawing
 * - no hint: what a bot would play is the only hint there is
 * - no undo or redo: a drawing runs against a clock, and taking back a guess
 * 		that has already been shown to the table would only confuse it
 * - no pass: a guesser who is stuck simply stops guessing, and the drawing's
 * 		clock closes the window for them
 */
const PictionaryApiGroup = HttpApiGroup.make( "pictionary" )
	.add(
		CreateGameApiEndpoint( PictionaryCreateInput ),
		GetViewApiEndpoint( PictionaryView, PictionaryConfig ),
		SubscribeApiEndpoint( PictionaryView, PictionaryConfig ),
		JoinGameApiEndpoint(),
		SpectateApiEndpoint(),
		StartGameApiEndpoint(),
		MoveApiEndpoint( "choose", ChooseInput ),
		RespondApiEndpoint( "guess", GuessInput ),
		AutoPlayApiEndpoint(),
		RematchApiEndpoint()
	)
	.middleware( AuthMiddleware )
	.prefix( "/pictionary" );

export const PictionaryApi = HttpApi.make( "api" ).add( PictionaryApiGroup ).prefix( "/api" );
