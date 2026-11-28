import * as Schema from "effect/Schema";

import type { GameData } from "@/swish/schema";
import { BaseGameConfig, InitializeInput, PlayerId, PositiveInt } from "@/swish/schema";


// --- Limits ----------------------------------------------------------------

/**
 * How many seats a table may have. Two is the least that is a game at all — one
 * drawing, one guessing — and eight is about where a guess feed stops being
 * readable while a drawing is still going on.
 */
export const PICTIONARY_MIN_PLAYER_COUNT = 2;
export const PICTIONARY_MAX_PLAYER_COUNT = 8;

/** How many times round the table the drawing passes. */
export const PICTIONARY_MAX_ROUNDS = 5;

/**
 * How long a drawing may run, in seconds. The lobby offers a few round numbers;
 * the bounds are what the engine will accept, and the low end is there so a
 * test can watch a window run out without waiting a minute for it.
 */
export const PICTIONARY_MIN_DRAW_SECONDS = 1;
export const PICTIONARY_MAX_DRAW_SECONDS = 180;
export const PICTIONARY_DRAW_SECONDS = [ 60, 80, 120 ] as const;

/** How many words the drawer is offered to pick from. */
export const PICTIONARY_CHOICE_COUNT = 3;

/**
 * How long the drawer may take to pick a word. Short, because the whole table is
 * waiting on a decision that should take a glance. A seat that lets it run out
 * is handed to `botMove`, which picks the first word on offer.
 */
export const PICTIONARY_CHOOSE_TIMEOUT_MILLIS = 20_000;

/** How long a machine-played drawer waits before it picks. */
export const PICTIONARY_BOT_DELAY_MILLIS = 2_000;

/**
 * The reasons a guess is turned away for being the wrong word, as opposed to
 * being sent at the wrong moment. Named so the handler can tell a miss — which
 * the table is shown, in the chat — from every other refusal, which it is not.
 *
 * A near miss is kept from the table on purpose: one letter off the word is as
 * good as the word to everybody still guessing.
 */
export const PICTIONARY_MISS = "Not quite.";
export const PICTIONARY_CLOSE = "So close!";


// --- Config / State / Views ------------------------------------------------

export type PictionaryPlayerCount = typeof PictionaryPlayerCount.Type;
export const PictionaryPlayerCount = Schema.Int.check(
	Schema.isGreaterThanOrEqualTo( PICTIONARY_MIN_PLAYER_COUNT ),
	Schema.isLessThanOrEqualTo( PICTIONARY_MAX_PLAYER_COUNT )
);

export type PictionaryRounds = typeof PictionaryRounds.Type;
export const PictionaryRounds = Schema.Int.check(
	Schema.isGreaterThanOrEqualTo( 1 ),
	Schema.isLessThanOrEqualTo( PICTIONARY_MAX_ROUNDS )
);

export type DrawSeconds = typeof DrawSeconds.Type;
export const DrawSeconds = Schema.Int.check(
	Schema.isGreaterThanOrEqualTo( PICTIONARY_MIN_DRAW_SECONDS ),
	Schema.isLessThanOrEqualTo( PICTIONARY_MAX_DRAW_SECONDS )
);

/**
 * What a table was created with. Extends `BaseGameConfig`
 * - playerCount: How many seats take turns drawing
 * - rounds: How many times the drawing goes round the table
 * - drawSeconds: How long each drawing runs before the guessing closes
 */
export type PictionaryConfig = typeof PictionaryConfig.Type;
export const PictionaryConfig = Schema.Struct( {
	...BaseGameConfig.fields,
	playerCount: PictionaryPlayerCount,
	rounds: PictionaryRounds,
	drawSeconds: DrawSeconds
} );

/**
 * The words on offer to the seat about to draw.
 * - drawer: Who is choosing
 * - words: What they may choose from
 */
export type Choices = typeof Choices.Type;
export const Choices = Schema.Struct( {
	drawer: PlayerId,
	words: Schema.Array( Schema.String )
} );

/**
 * The drawing under way.
 * - drawer: Who is drawing
 * - word: What they are drawing
 * - correct: Who has guessed it, in the order they did. The order is the score:
 * 			the guessing window's frames carry no clock, so who was first is the
 * 			only thing replay can be sure of
 */
export type Round = typeof Round.Type;
export const Round = Schema.Struct( {
	drawer: PlayerId,
	word: Schema.String,
	correct: Schema.Array( PlayerId )
} );

/**
 * A finished drawing, as the table is shown it between turns.
 * - drawer: Who drew it
 * - word: What it was, no longer secret
 * - awards: What each seat scored from it. Only seats that scored are listed
 */
export type RoundResult = typeof RoundResult.Type;
export const RoundResult = Schema.Struct( {
	drawer: PlayerId,
	word: Schema.String,
	awards: Schema.Record( PlayerId, PositiveInt )
} );

/**
 * - scores: Each seat's running total. A seat that has not scored has no entry,
 * 			so read it through `scoreOf`
 * - turnsPlayed: How many drawings have finished. What ends the game
 * - choices: The words dealt to the next drawer, until they pick one
 * - round: The drawing under way, from the pick until the guessing closes
 * - history: Every finished drawing, oldest first
 * - used: Every word dealt so far, chosen or not, so no word comes up twice
 */
export type PictionaryState = typeof PictionaryState.Type;
export const PictionaryState = Schema.Struct( {
	scores: Schema.Record( PlayerId, PositiveInt ),
	turnsPlayed: PositiveInt,
	choices: Schema.optional( Choices ),
	round: Schema.optional( Round ),
	history: Schema.Array( RoundResult ),
	used: Schema.Array( Schema.String )
} );

/**
 * Where the table is in a turn.
 * - choosing: The drawer is picking a word
 * - drawing: The drawer is drawing and everyone else is guessing
 * - idle: Neither — before the start, and after the end
 */
export type PictionaryPhase = typeof PictionaryPhase.Type;
export const PictionaryPhase = Schema.Literals( [ "choosing", "drawing", "idle" ] );

/**
 * One shape for every audience. What varies is whether `choices` and `word` are
 * filled in, never whether they exist.
 *
 * - phase: Where the turn is
 * - drawer: Whose turn it is to draw. Absent only while `idle`
 * - turn: Which drawing this is, counting from zero. The canvas is keyed on it,
 * 			so strokes from the last drawing can never land on this one
 * - turns: How many drawings the game has in all
 * - choices: The words on offer. Filled for the drawer while they choose, and
 * 			empty for everyone else
 * - mask: The word's shape — an underscore per letter, spaces and punctuation
 * 			kept — so a guesser knows how long it is. Empty unless `drawing`
 * - word: The word itself. For the drawer, for a guesser who has already got
 * 			it, and for nobody else until the drawing is over
 * - correct: Who has guessed the word so far, in order
 * - scores: Every seat's running total, unscored seats included at zero
 * - lastRound: The drawing that finished most recently, for the reveal
 * - playerId: The seat this view was built for. Absent on the table's
 */
export type PictionaryView = typeof PictionaryView.Type;
export const PictionaryView = Schema.Struct( {
	phase: PictionaryPhase,
	drawer: Schema.optional( PlayerId ),
	turn: PositiveInt,
	turns: PositiveInt,
	choices: Schema.Array( Schema.String ),
	mask: Schema.String,
	word: Schema.optional( Schema.String ),
	correct: Schema.Array( PlayerId ),
	scores: Schema.Record( PlayerId, PositiveInt ),
	lastRound: Schema.optional( RoundResult ),
	playerId: Schema.optional( PlayerId )
} );

/** What the bot decides from: the seat's own redacted view. */
export type PictionaryBotData = GameData<PictionaryView, PictionaryConfig>;


// --- Move Inputs -----------------------------------------------------------

/**
 * The input required to pick the word to draw.
 * - word: One of the words on offer
 */
export type ChooseInput = typeof ChooseInput.Type;
export const ChooseInput = Schema.Struct( { word: Schema.String } );

/**
 * The input required to guess the drawing.
 * - text: The guess, in any case and with any spacing
 */
export type GuessInput = typeof GuessInput.Type;
export const GuessInput = Schema.Struct( { text: Schema.String.check( Schema.isMaxLength( 64 ) ) } );

/**
 * Every move this game declares, name → input schema. The structure's
 * `schemas.moves` is built from it.
 *
 * There is no hint endpoint over it. A hint is what a bot would play, and a bot
 * can neither draw nor guess a drawing; the only thing it could ever suggest is
 * the first word on offer.
 */
export const PictionaryMoveSchemas = {
	choose: ChooseInput,
	guess: GuessInput
};

export type PictionaryMoves = {
	choose: ChooseInput;
	guess: GuessInput;
};

export type PictionaryInitializeInput = typeof PictionaryInitializeInput.Type;
export const PictionaryInitializeInput = InitializeInput( PictionaryConfig );

/**
 * The input required to create a Pictionary game.
 * - playerCount: How many seats to open
 * - rounds: How many times round the table
 * - drawSeconds: How long each drawing runs
 */
export type PictionaryCreateInput = typeof PictionaryCreateInput.Type;
export const PictionaryCreateInput = Schema.Struct( {
	playerCount: PictionaryPlayerCount,
	rounds: PictionaryRounds,
	drawSeconds: DrawSeconds
} );


// --- Domain Events ---------------------------------------------------------

/**
 * Emitted when the next drawer is dealt the words to pick from. Records them as
 * used, so they are not dealt again this game.
 */
export type ChoicesDealtEvent = typeof ChoicesDealtEvent.Type;
export const ChoicesDealtEvent = Schema.TaggedStruct( "pictionary/ev/ChoicesDealt", {
	drawer: PlayerId,
	words: Schema.Array( Schema.String )
} );

/**
 * Emitted when the drawer picks. Puts away the choices and starts the drawing.
 */
export type WordChosenEvent = typeof WordChosenEvent.Type;
export const WordChosenEvent = Schema.TaggedStruct( "pictionary/ev/WordChosen", {
	drawer: PlayerId,
	word: Schema.String
} );

/**
 * Emitted when a guesser gets the word. Carries who, never what they typed —
 * the word is in the state already, and a copy in the log would be one more
 * place it had to be kept out of.
 */
export type GuessedEvent = typeof GuessedEvent.Type;
export const GuessedEvent = Schema.TaggedStruct( "pictionary/ev/Guessed", {
	playerId: PlayerId
} );

/**
 * Emitted when the guessing closes. Banks the awards, files the drawing in the
 * history and ends the turn's round.
 */
export type RoundScoredEvent = typeof RoundScoredEvent.Type;
export const RoundScoredEvent = Schema.TaggedStruct( "pictionary/ev/RoundScored", {
	drawer: PlayerId,
	word: Schema.String,
	awards: Schema.Record( PlayerId, PositiveInt )
} );

export type PictionaryEvents = typeof PictionaryEvents.Type;
export const PictionaryEvents = Schema.Union( [
	ChoicesDealtEvent,
	WordChosenEvent,
	GuessedEvent,
	RoundScoredEvent
] );
