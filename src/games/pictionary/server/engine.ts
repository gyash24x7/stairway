import { produce } from "immer";

import {
	ChoicesDealtEvent,
	GuessedEvent,
	PICTIONARY_BOT_DELAY_MILLIS,
	PICTIONARY_CHOOSE_TIMEOUT_MILLIS,
	PICTIONARY_CLOSE,
	PICTIONARY_MISS,
	PictionaryConfig,
	PictionaryEvents,
	PictionaryMoveSchemas,
	PictionaryState,
	PictionaryView,
	RoundScoredEvent,
	WordChosenEvent
} from "@/games/pictionary/schema";
import {
	awardsFor,
	dealChoices,
	isClose,
	isCorrect,
	maskOf,
	nextDrawer,
	scoreOf,
	totalTurns
} from "@/games/pictionary/utils";
import { InvalidMove } from "@/swish/errors";
import type { PlayerId } from "@/swish/schema";
import { InteractionOpened, Standing, Standings } from "@/swish/schema";
import { makeEngine } from "@/swish/server/engine";
import { playerIdFor } from "@/swish/utils";


/**
 * The pictionary game's runtime, built from its declarative structure.
 *
 * A turn is one drawing, and it is made of two parts the engine already knows
 * how to run. The drawer's own move is `choose`: picking the word, on the turn
 * clock. Picking opens the `guessing` window over everybody else, and the turn
 * is suspended on it — the drawer has nothing more to *play*, since drawing is
 * not a move, and the guessers answer the window rather than taking turns. When
 * the window closes, because everybody got the word or because the drawing ran
 * out of time, the engine finishes the drawer's turn and the cursor moves on.
 *
 * The strokes themselves never come near any of this. They go over the canvas
 * socket (`server/canvas-socket.ts`), which only asks this entity who may draw.
 * A drawing is hundreds of small updates a second, and as commits each one
 * would be a write to the game document and, at the end, a row in the archive.
 *
 * There are no bots to seat. A bot cannot draw, and a bot cannot read a drawing,
 * so `botMove` only exists for a drawer whose choosing clock ran out, and
 * `botRespond` declines, which lets a seat on auto-play out of the window.
 */
export const {
	Engine: PictionaryEngine,
	EngineLive: PictionaryEngineLive,
	Structure: PictionaryStructure
} = makeEngine( {
	name: "pictionary",

	schemas: {
		state: PictionaryState,
		config: PictionaryConfig,
		events: PictionaryEvents,
		view: PictionaryView,
		moves: PictionaryMoveSchemas
	},

	/**
	 * Four seats, twice round the table, eighty seconds a drawing. The turn
	 * clock only covers choosing the word; the drawing is timed by its window.
	 */
	defaultConfig: () => PictionaryConfig.make( {
		playerCount: 4,
		rounds: 2,
		drawSeconds: 80,
		autoStart: true,
		botDelayMillis: PICTIONARY_BOT_DELAY_MILLIS,
		moveTimeoutMillis: PICTIONARY_CHOOSE_TIMEOUT_MILLIS
	} ),

	/**
	 * Nothing to draw yet: the words are dealt one drawer at a time, at `start`
	 * and as each drawing closes, so that every deal knows what has come up.
	 */
	setup: () => PictionaryState.make( {
		scores: {},
		turnsPlayed: 0,
		history: [],
		used: []
	} ),

	apply: ( state, event ) => produce( state, draft => {
		switch ( event._tag ) {
			case "pictionary/ev/ChoicesDealt":
				draft.choices = { drawer: event.drawer, words: [ ...event.words ] };
				draft.used.push( ...event.words );
				return;

			case "pictionary/ev/WordChosen":
				draft.choices = undefined;
				draft.round = { drawer: event.drawer, word: event.word, correct: [] };
				return;

			case "pictionary/ev/Guessed":
				draft.round?.correct.push( event.playerId );
				return;

			case "pictionary/ev/RoundScored":
				for ( const [ playerId, points ] of Object.entries( event.awards ) ) {
					draft.scores[ playerId as PlayerId ] = scoreOf( state, playerId as PlayerId ) + points;
				}
				draft.history.push( {
					drawer: event.drawer,
					word: event.word,
					awards: { ...event.awards }
				} );
				draft.round = undefined;
				draft.turnsPlayed += 1;
		}
	} ),

	/**
	 * Over once every seat has drawn `rounds` times. Asked after every move, and
	 * never while the guessing window is open, so a game cannot end partway
	 * through somebody's drawing.
	 */
	endIf: ( { state, config, context } ) => context.players.length > 0
		&& state.turnsPlayed >= totalTurns( config, context ),

	hooks: {

		/**
		 * The first drawer is dealt their words here rather than in `setup`: at
		 * `initialize` nobody is seated, so there is nobody to deal to.
		 */
		onStart: ( { state, context }, rng ) => {
			const drawer = context.currentPlayer ?? context.players[ 0 ];
			return drawer
				? [ ChoicesDealtEvent.make( { drawer, words: dealChoices( state, rng( "choices" ) ) } ) ]
				: [];
		}
	},

	/**
	 * Ranked by score, highest first, ties sharing a rank. A `winner` is named
	 * only when exactly one seat holds the top score.
	 */
	resolveResults: ( { state, context } ) => {
		const score = ( playerId: PlayerId ) => scoreOf( state, playerId );

		const ranking = [ ...context.players ]
			.sort( ( left, right ) => score( right ) - score( left ) )
			.map( playerId => Standing.make( {
				playerId,
				rank: 1 + context.players.filter( other => score( other ) > score( playerId ) ).length,
				score: score( playerId )
			} ) );

		const best = Math.max( ...context.players.map( score ) );
		const leaders = context.players.filter( playerId => score( playerId ) === best );

		return Standings.make( {
			ranking,
			winner: leaders.length === 1 ? leaders[ 0 ] : undefined
		} );
	},

	/**
	 * One shape for everybody. The two secrets are the words on offer and the
	 * word being drawn. The offer is the drawer's alone. The word is the drawer's,
	 * and becomes each guesser's as they get it — they have it already, and
	 * showing it lets them watch the rest of the table chase it. Everybody else
	 * gets its shape until the drawing is over, when `lastRound` names it.
	 */
	view: ( { state, config, context }, audience ) => {
		const viewer = playerIdFor( audience );
		const round = state.round;
		const knows = round !== undefined && viewer !== undefined
			&& ( viewer === round.drawer || round.correct.includes( viewer ) );

		return PictionaryView.make( {
			phase: round ? "drawing" : state.choices ? "choosing" : "idle",
			drawer: round?.drawer ?? state.choices?.drawer,
			turn: state.turnsPlayed,
			turns: totalTurns( config, context ),
			choices: state.choices && state.choices.drawer === viewer ? state.choices.words : [],
			mask: round ? maskOf( round.word ) : "",
			word: knows ? round.word : undefined,
			correct: round?.correct ?? [],
			scores: Object.fromEntries( context.players.map( playerId => [
				playerId,
				scoreOf( state, playerId )
			] ) ),
			lastRound: state.history.at( -1 ),
			playerId: viewer
		} );
	},

	moves: {
		choose: {
			validate: ( { state }, playerId, input ) => {
				if ( state.choices?.drawer !== playerId ) {
					return new InvalidMove( { move: "choose", reason: "You have no words to choose from." } );
				}

				if ( !state.choices.words.includes( input.word ) ) {
					return new InvalidMove( { move: "choose", reason: "That word was not on offer." } );
				}

				return;
			},

			/**
			 * Picking the word starts the drawing: the `guessing` window opens over
			 * everybody but the drawer, on the drawing's clock. `choose` ends the
			 * turn, so the engine holds the turn on the window and finishes it once
			 * the window closes.
			 */
			execute: ( { config, context }, playerId, input ) => [
				WordChosenEvent.make( { drawer: playerId, word: input.word } ),
				InteractionOpened.make( {
					kind: "guessing",
					initiator: playerId,
					responders: context.players.filter( seat => seat !== playerId ),
					timeoutMillis: config.drawSeconds * 1000
				} )
			]
		},

		guess: {

			/**
			 * A wrong guess is refused rather than recorded. The engine checks this
			 * before it writes a response, so a miss commits nothing and leaves the
			 * guesser in the window to try again — which is the game. The two reasons
			 * a guess can be wrong are named constants so the handler can tell them
			 * from every other refusal; see `PICTIONARY_MISS`.
			 */
			validate: ( { state }, playerId, input ) => {
				const round = state.round;
				if ( !round ) {
					return new InvalidMove( { move: "guess", reason: "Nobody is drawing." } );
				}

				if ( playerId === round.drawer ) {
					return new InvalidMove( { move: "guess", reason: "You are the one drawing." } );
				}

				if ( round.correct.includes( playerId ) ) {
					return new InvalidMove( { move: "guess", reason: "You have already got it." } );
				}

				if ( isCorrect( input.text, round.word ) ) {
					return;
				}

				return new InvalidMove( {
					move: "guess",
					reason: isClose( input.text, round.word ) ? PICTIONARY_CLOSE : PICTIONARY_MISS
				} );
			},

			execute: ( _data, playerId ) => [ GuessedEvent.make( { playerId } ) ]
		}
	},

	interactions: {

		/**
		 * The drawing itself, as far as the engine is concerned: a question put to
		 * every seat but the drawer, answered by getting the word.
		 *
		 * `all`, because everybody may get there, and the drawing should end the
		 * moment the last of them does rather than run out its clock. A seat that
		 * never gets it is recorded as having run out of time, which is all that
		 * not guessing a drawing amounts to.
		 */
		guessing: {
			moves: [ "guess" ],
			resolution: "all",
			allowPass: true,
			onResolve: ( { state, config, context }, _frame, rng ) => {
				const round = state.round;
				if ( !round ) {
					return [];
				}

				const scored = RoundScoredEvent.make( {
					drawer: round.drawer,
					word: round.word,
					awards: awardsFor( round )
				} );

				if ( state.turnsPlayed + 1 >= totalTurns( config, context ) ) {
					return [ scored ];
				}

				return [
					scored,
					ChoicesDealtEvent.make( {
						drawer: nextDrawer( context, round.drawer ),
						words: dealChoices( state, rng( "choices" ) )
					} )
				];
			}
		}
	},

	/**
	 * Spelt out, though it is the engine's default, because the guessing window
	 * deals the next drawer their words before the engine moves the cursor, and
	 * both have to land on the same seat.
	 */
	resolveNextPlayer: ( { context }, playerId ) => nextDrawer( context, playerId ),

	/**
	 * Only ever asked for a drawer whose choosing clock ran out, or who handed
	 * the seat over. It takes the first word on offer — there is nothing to weigh.
	 */
	botMove: ( { state } ) => {
		const word = state.choices[ 0 ];
		return state.phase === "choosing" && state.drawer === state.playerId && word !== undefined
			? { moveType: "choose" as const, input: { word } }
			: undefined;
	},

	/**
	 * A bot cannot read a drawing. Declining lets a seat on auto-play out of the
	 * window, so the drawing ends as soon as every person at the table has it.
	 */
	botRespond: () => undefined
} );
