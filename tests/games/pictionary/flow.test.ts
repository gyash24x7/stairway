import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { assert, describe, it } from "@effect/vitest";

import type { Table } from "@tests/harness/table";
import { makeTable, PARKED, rejectionTag } from "@tests/harness/table";
import { makeUsers } from "@tests/harness/users";

import {
	PictionaryEngine,
	PictionaryEngineLive,
	PictionaryStructure
} from "@/games/pictionary/server/engine";
import type { PlayerId } from "@/swish/schema";


const Pictionary = {
	Engine: PictionaryEngine,
	EngineLive: PictionaryEngineLive,
	Structure: PictionaryStructure
};

const PLAYERS = Object.values( makeUsers( [ "alice", "bob", "carol" ] as const ) );

const alice = "alice" as PlayerId;
const bob = "bob" as PlayerId;
const carol = "carol" as PlayerId;

const table = ( name: string, config = {} ) => makeTable( Pictionary, {
	players: PLAYERS,
	name,
	config: { playerCount: 3, rounds: 1, ...PARKED, ...config }
} );

const started = ( name: string, config = {} ) => Effect.gen( function* () {
	const game = yield* table( name, config );
	yield* game.joinAll();
	return game;
} );

/** The seat drawing now picks the first word on offer; the word is handed back. */
const pick = ( game: Table<typeof PictionaryStructure> ) => Effect.gen( function* () {
	const drawer = ( yield* game.state() ).drawer!;
	const word = ( yield* game.state( drawer ) ).choices[ 0 ]!;
	yield* game.move( drawer, "choose", { word } );
	return { drawer, word };
} );

/** Plays one whole drawing: the drawer picks, and `guessers` get it in that order. */
const playTurn = (
	game: Table<typeof PictionaryStructure>,
	order: ( drawer: PlayerId ) => ReadonlyArray<PlayerId>
) =>
	Effect.gen( function* () {
		const { drawer, word } = yield* pick( game );
		for ( const seat of order( drawer ) ) {
			yield* game.respond( seat, "guess", { text: word } );
		}
		return { drawer, word };
	} );


describe( "pictionary flow", () => {

	describe( "the start", () => {

		it.live(
			"starts once the table is full, with the first seat choosing",
			() => Effect.gen( function* () {
				const game = yield* started( "start-full" );
				const view = yield* game.view();

				assert.strictEqual( view.status, "IN_PROGRESS" );
				assert.strictEqual( view.view.phase, "choosing" );
				assert.strictEqual( view.view.drawer, alice );
				assert.strictEqual( view.view.turns, 3 );
				assert.deepStrictEqual( { ...view.view.scores }, { alice: 0, bob: 0, carol: 0 } );
			} )
		);

		it.live( "waits for the table to fill", () => Effect.gen( function* () {
			const game = yield* table( "start-waiting" );
			assert.strictEqual( ( yield* game.status() ), "CREATED" );
			assert.strictEqual( ( yield* game.state() ).phase, "idle" );
		} ) );
	} );

	describe( "a drawing", () => {

		it.live(
			"opens the guessing window over everybody but the drawer",
			() => Effect.gen( function* () {
				const game = yield* started( "turn-window" );
				yield* pick( game );

				const frame = yield* game.frame();
				assert.strictEqual( frame?.kind, "guessing" );
				assert.deepStrictEqual( [ ...frame!.responders ], [ bob, carol ] );
				assert.strictEqual( frame?.resolution, "all" );
				assert.strictEqual( ( yield* game.state() ).phase, "drawing" );
			} )
		);

		it.live(
			"closes when the last guesser gets it, scores it, and passes the pencil on",
			() => Effect.gen( function* () {
				const game = yield* started( "turn-close" );
				const { word } = yield* playTurn( game, () => [ carol, bob ] );

				const view = yield* game.view();
				assert.isUndefined( yield* game.frame() );
				assert.strictEqual( view.view.phase, "choosing" );
				assert.strictEqual( view.view.drawer, bob );
				assert.strictEqual( view.context.currentPlayer, bob );
				assert.strictEqual( view.view.turn, 1 );

				// carol first, bob second, alice paid for both.
				assert.deepStrictEqual( { ...view.view.scores }, { alice: 6, bob: 8, carol: 10 } );
				assert.strictEqual( view.view.lastRound?.word, word );

				// The next drawer has words to pick from, and none of them is the last word.
				const offered = ( yield* game.state( "bob" ) ).choices;
				assert.strictEqual( offered.length, 3 );
				assert.notInclude( offered, word );
			} )
		);

		it.live( "closes on the clock with whatever was guessed", () => Effect.gen( function* () {
			const game = yield* started( "turn-clock", { drawSeconds: 1 } );
			const { word } = yield* pick( game );
			yield* game.respond( "bob", "guess", { text: word } );

			const view = yield* game.waitUntil(
				got => got.view.phase === "choosing" && got.view.turn === 1,
				Duration.seconds( 4 )
			);
			assert.deepStrictEqual( { ...view.view.scores }, { alice: 3, bob: 10, carol: 0 } );
			assert.strictEqual( view.view.drawer, bob );
		} ) );

		it.live( "scores nobody for a drawing nobody got", () => Effect.gen( function* () {
			const game = yield* started( "turn-nobody", { drawSeconds: 1 } );
			yield* pick( game );

			const view = yield* game.waitUntil( got => got.view.turn === 1, Duration.seconds( 4 ) );
			assert.deepStrictEqual( { ...view.view.scores }, { alice: 0, bob: 0, carol: 0 } );
			assert.deepStrictEqual( { ...view.view.lastRound?.awards }, {} );
		} ) );

		it.live(
			"picks the first word for a drawer whose choosing clock runs out",
			() => Effect.gen( function* () {
				const game = yield* started(
					"turn-choose-clock",
					{ moveTimeoutMillis: 100, botDelayMillis: 50 }
				);
				const offered = ( yield* game.state( "alice" ) ).choices;

				const view = yield* game.waitUntil(
					got => got.view.phase === "drawing",
					Duration.seconds( 3 )
				);
				assert.strictEqual( ( yield* game.state( "alice" ) ).word, offered[ 0 ] );
				assert.strictEqual( view.view.drawer, alice );
			} )
		);
	} );

	describe( "the end", () => {

		it.live(
			"ends after every seat has drawn, with standings by score",
			() => Effect.gen( function* () {
				const game = yield* started( "end-standings" );

				// alice draws, carol then bob guess; bob draws, alice guesses; carol
				// draws, nobody but bob gets it.
				yield* playTurn( game, () => [ carol, bob ] );
				yield* playTurn( game, () => [ alice, carol ] );
				yield* playTurn( game, () => [ bob, alice ] );

				const view = yield* game.view();
				assert.strictEqual( view.status, "COMPLETED" );
				assert.strictEqual( view.view.phase, "idle" );

				// alice: 6 + 10 + 8 = 24; bob: 8 + 6 + 10 = 24; carol: 10 + 8 + 6 = 24.
				assert.deepStrictEqual( { ...view.view.scores }, { alice: 24, bob: 24, carol: 24 } );
				assert.isUndefined( view.results?.winner );
				assert.isTrue( view.results!.ranking.every( standing => standing.rank === 1 ) );
			} )
		);

		it.live( "names the winner when one seat leads", () => Effect.gen( function* () {
			const game = yield* started( "end-winner" );

			yield* playTurn( game, () => [ bob, carol ] );
			yield* playTurn( game, () => [ alice, carol ] );
			yield* playTurn( game, () => [ alice, bob ] );

			const results = yield* game.results();
			assert.strictEqual( results?.winner, alice );
			assert.strictEqual( results?.ranking[ 0 ]?.playerId, alice );
		} ) );

		it.live( "refuses moves once it is over", () => Effect.gen( function* () {
			const game = yield* started( "end-refuse" );
			yield* playTurn( game, () => [ bob, carol ] );
			yield* playTurn( game, () => [ alice, carol ] );
			yield* playTurn( game, () => [ alice, bob ] );

			const tag = yield* rejectionTag( game.move( "alice", "choose", { word: "cat" } ) );
			assert.strictEqual( tag, "swish/GameNotInProgress" );
		} ) );
	} );
} );
