import { assert, describe, it } from "@effect/vitest";

import type { Round } from "@/games/pictionary/schema";
import { PICTIONARY_CHOICE_COUNT, PictionaryState } from "@/games/pictionary/schema";
import {
	awardsFor,
	dealChoices,
	isClose,
	isCorrect,
	maskOf,
	nextDrawer,
	normalise
} from "@/games/pictionary/utils";
import { WORDS } from "@/games/pictionary/words";
import { makeRng } from "@/shared/utils/rng";
import type { GameContext, PlayerId } from "@/swish/schema";


const alice = "alice" as PlayerId;
const bob = "bob" as PlayerId;
const carol = "carol" as PlayerId;
const dave = "dave" as PlayerId;

const round = ( correct: ReadonlyArray<PlayerId> ): Round => ( {
	drawer: alice,
	word: "cat",
	correct
} );

const empty = PictionaryState.make( { scores: {}, turnsPlayed: 0, history: [], used: [] } );


describe( "pictionary utils", () => {

	describe( "the word list", () => {

		it( "holds every word once, lowercase", () => {
			assert.strictEqual( new Set( WORDS ).size, WORDS.length );
			assert.isTrue( WORDS.every( word => word === word.toLowerCase() && word === word.trim() ) );
		} );
	} );

	describe( "matching a guess", () => {

		it( "ignores case, surrounding space and doubled spaces", () => {
			assert.isTrue( isCorrect( "  Hot   DOG ", "hot dog" ) );
			assert.strictEqual( normalise( "  Hot   DOG " ), "hot dog" );
		} );

		it( "treats a hyphen and a space alike", () => {
			assert.isTrue( isCorrect( "yo yo", "yo-yo" ) );
			assert.isTrue( isCorrect( "yo-yo", "yo-yo" ) );
		} );

		it( "refuses a different word", () => {
			assert.isFalse( isCorrect( "dog", "cat" ) );
		} );

		it( "calls a guess one slip away close", () => {
			assert.isTrue( isClose( "elephent", "elephant" ) );
			assert.isTrue( isClose( "giraffe", "girafe" ) );
			assert.isTrue( isClose( "pizzas", "pizza" ) );
		} );

		it( "does not call a short word close", () => {
			assert.isFalse( isClose( "bat", "cat" ) );
		} );

		it( "does not call a guess two slips away close", () => {
			assert.isFalse( isClose( "grafe", "giraffe" ) );
		} );
	} );

	describe( "the mask", () => {

		it( "hides the letters and keeps the rest", () => {
			assert.strictEqual( maskOf( "hot dog" ), "___ ___" );
			assert.strictEqual( maskOf( "yo-yo" ), "__-__" );
		} );
	} );

	describe( "scoring", () => {

		it( "pays the guessers by order, down to a floor", () => {
			const awards = awardsFor( {
				drawer: alice,
				word: "cat",
				correct: [ bob, carol, dave, "erin" as PlayerId, "frank" as PlayerId ]
			} );
			assert.strictEqual( awards[ bob ], 10 );
			assert.strictEqual( awards[ carol ], 8 );
			assert.strictEqual( awards[ dave ], 6 );
			assert.strictEqual( awards[ "erin" as PlayerId ], 4 );
			assert.strictEqual( awards[ "frank" as PlayerId ], 4 );
		} );

		it( "pays the drawer for each seat that got it", () => {
			assert.strictEqual( awardsFor( round( [ bob, carol ] ) )[ alice ], 6 );
		} );

		it( "pays nobody for a drawing nobody got", () => {
			assert.deepStrictEqual( awardsFor( round( [] ) ), {} );
		} );
	} );

	describe( "dealing", () => {

		it( "deals distinct words from the list", () => {
			const words = dealChoices( empty, makeRng( "deal" ) );
			assert.strictEqual( words.length, PICTIONARY_CHOICE_COUNT );
			assert.strictEqual( new Set( words ).size, PICTIONARY_CHOICE_COUNT );
			assert.isTrue( words.every( word => WORDS.includes( word ) ) );
		} );

		it( "never deals a word that has come up", () => {
			const used = WORDS.slice( 0, WORDS.length - PICTIONARY_CHOICE_COUNT );
			const words = dealChoices( { ...empty, used }, makeRng( "deal" ) );
			assert.deepStrictEqual(
				[ ...words ].sort(),
				WORDS.slice( -PICTIONARY_CHOICE_COUNT ).toSorted()
			);
		} );

		it( "starts the list over once it runs dry", () => {
			const words = dealChoices( { ...empty, used: [ ...WORDS ] }, makeRng( "deal" ) );
			assert.strictEqual( words.length, PICTIONARY_CHOICE_COUNT );
		} );
	} );

	describe( "the next drawer", () => {

		it( "goes round the table and wraps", () => {
			const context = { players: [ alice, bob, carol ] } as unknown as GameContext;
			assert.strictEqual( nextDrawer( context, alice ), bob );
			assert.strictEqual( nextDrawer( context, carol ), alice );
		} );
	} );
} );
