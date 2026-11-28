import * as Effect from "effect/Effect";

import { assert, describe, it } from "@effect/vitest";

import type { Table } from "@tests/harness/table";
import { makeTable, PARKED, rejection, rejectionTag } from "@tests/harness/table";
import { makeUsers } from "@tests/harness/users";

import { PICTIONARY_CLOSE, PICTIONARY_MISS } from "@/games/pictionary/schema";
import {
	PictionaryEngine,
	PictionaryEngineLive,
	PictionaryStructure
} from "@/games/pictionary/server/engine";
import { WORDS } from "@/games/pictionary/words";
import type { InvalidMove } from "@/swish/errors";


const Pictionary = {
	Engine: PictionaryEngine,
	EngineLive: PictionaryEngineLive,
	Structure: PictionaryStructure
};

const PLAYERS = Object.values( makeUsers( [ "alice", "bob", "carol" ] as const ) );

/** A started three-seat table, with every clock parked. */
const started = ( name: string, config = {} ) => Effect.gen( function* () {
	const game = yield* makeTable( Pictionary, {
		players: PLAYERS,
		name,
		config: { playerCount: 3, rounds: 1, ...PARKED, ...config }
	} );

	yield* game.joinAll();
	return game;
} );

/** Has alice — the first drawer — pick the first word she was offered, and hands it back. */
const drawing = ( game: Table<typeof PictionaryStructure> ) => Effect.gen( function* () {
	const word = ( yield* game.state( "alice" ) ).choices[ 0 ]!;
	yield* game.move( "alice", "choose", { word } );
	return word;
} );

/** A word that is certainly not `word`, and not one slip from it either. */
const wrongFor = ( word: string ) => WORDS.find( other => other.length >
	6 &&
	!other.includes( word ) &&
	other !==
	word )!;


describe( "pictionary rules", () => {

	describe( "choosing", () => {

		it.live( "refuses a word that was not on offer", () => Effect.gen( function* () {
			const game = yield* started( "choose-offer" );
			const offered = ( yield* game.state( "alice" ) ).choices;
			const other = WORDS.find( word => !offered.includes( word ) )!;

			const error = yield* rejection( game.move( "alice", "choose", { word: other } ) );
			assert.strictEqual( ( error as InvalidMove )._tag, "swish/InvalidMove" );
		} ) );

		it.live( "refuses anybody but the drawer", () => Effect.gen( function* () {
			const game = yield* started( "choose-drawer" );
			const offered = ( yield* game.state( "alice" ) ).choices;

			const tag = yield* rejectionTag( game.move( "bob", "choose", { word: offered[ 0 ]! } ) );
			assert.strictEqual( tag, "swish/NotYourTurn" );
		} ) );
	} );

	describe( "guessing", () => {

		it.live( "turns a wrong guess away and commits nothing", () => Effect.gen( function* () {
			const game = yield* started( "guess-wrong" );
			const word = yield* drawing( game );
			const before = ( yield* game.view() ).version;

			const error = yield* rejection( game.respond( "bob", "guess", { text: wrongFor( word ) } ) );
			assert.strictEqual( ( error as InvalidMove ).reason, PICTIONARY_MISS );
			assert.strictEqual( ( yield* game.view() ).version, before );

			// Still in the window, free to try again.
			assert.isTrue( ( yield* game.frame() )!.pending.includes( "bob" as never ) );
		} ) );

		it.live( "tells a near miss apart from a wrong guess", () => Effect.gen( function* () {
			const game = yield* makeTable( Pictionary, {
				players: PLAYERS,
				name: "guess-close",
				config: { playerCount: 3, rounds: 1, ...PARKED }
			} );
			yield* game.joinAll();

			const offered = ( yield* game.state( "alice" ) ).choices;
			const word = offered.find( candidate => candidate.length >
				3 &&
				/^[a-z]+$/.test( candidate ) );
			if ( !word ) {
				return;
			}
			yield* game.move( "alice", "choose", { word } );

			const error = yield* rejection( game.respond( "bob", "guess", { text: `${ word }x` } ) );
			assert.strictEqual( ( error as InvalidMove ).reason, PICTIONARY_CLOSE );
		} ) );

		it.live( "takes the right word in any case", () => Effect.gen( function* () {
			const game = yield* started( "guess-right" );
			const word = yield* drawing( game );

			yield* game.respond( "bob", "guess", { text: `  ${ word.toUpperCase() } ` } );
			assert.deepStrictEqual( [ ...( yield* game.state() ).correct ], [ "bob" ] );
		} ) );

		it.live( "does not let the drawer guess", () => Effect.gen( function* () {
			const game = yield* started( "guess-drawer" );
			const word = yield* drawing( game );

			// The drawer is not one of the window's responders, so the engine
			// refuses before the game's own rules are ever asked.
			const tag = yield* rejectionTag( game.respond( "alice", "guess", { text: word } ) );
			assert.strictEqual( tag, "swish/InteractionInProgress" );
		} ) );

		it.live( "does not let a guesser guess twice", () => Effect.gen( function* () {
			const game = yield* started( "guess-twice" );
			const word = yield* drawing( game );

			yield* game.respond( "bob", "guess", { text: word } );
			// Answering took bob off the window, so it no longer asks him anything.
			const tag = yield* rejectionTag( game.respond( "bob", "guess", { text: word } ) );
			assert.strictEqual( tag, "swish/InteractionInProgress" );
		} ) );
	} );

	describe( "redaction", () => {

		it.live( "shows the offer to the drawer alone", () => Effect.gen( function* () {
			const game = yield* started( "redact-offer" );

			assert.strictEqual( ( yield* game.state( "alice" ) ).choices.length, 3 );
			assert.strictEqual( ( yield* game.state( "bob" ) ).choices.length, 0 );
			assert.strictEqual( ( yield* game.state() ).choices.length, 0 );
		} ) );

		it.live(
			"shows the word to the drawer and to those who got it, and its shape to the rest",
			() => Effect.gen( function* () {
				const game = yield* started( "redact-word" );
				const word = yield* drawing( game );

				assert.strictEqual( ( yield* game.state( "alice" ) ).word, word );
				assert.isUndefined( ( yield* game.state( "bob" ) ).word );
				assert.isUndefined( ( yield* game.state() ).word );
				assert.strictEqual( ( yield* game.state( "bob" ) ).mask.length, word.length );

				yield* game.respond( "bob", "guess", { text: word } );
				assert.strictEqual( ( yield* game.state( "bob" ) ).word, word );
				assert.isUndefined( ( yield* game.state( "carol" ) ).word );
				assert.isUndefined( ( yield* game.state() ).word );
			} )
		);
	} );
} );
