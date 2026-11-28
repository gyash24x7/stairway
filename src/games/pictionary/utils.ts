import type { PictionaryConfig, PictionaryState, Round } from "@/games/pictionary/schema";
import { PICTIONARY_CHOICE_COUNT } from "@/games/pictionary/schema";
import { WORDS } from "@/games/pictionary/words";
import type { Rng } from "@/shared/utils/rng";
import type { GameContext, PlayerId } from "@/swish/schema";
import { nextInOrder } from "@/swish/utils";


/** What the first correct guesser scores; each one after scores two fewer. */
const FIRST_GUESS_POINTS = 10;
const GUESS_POINTS_STEP = 2;

/** The least a correct guess is worth, however late it came. */
const MIN_GUESS_POINTS = 4;

/** What the drawer scores for each seat that got the word. */
const DRAWER_POINTS = 3;

/**
 * A guess, or a word, reduced to what is compared: lowercase, trimmed, and with
 * runs of whitespace collapsed to one space. Hyphens are kept — "yo-yo" is
 * spelt that way — but a guess that spaces it out still matches, since both
 * sides are passed through here.
 */
export const normalise = ( text: string ) =>
	text.trim().toLowerCase().replaceAll( "-", " " ).replaceAll( /\s+/g, " " );

/**
 * Edit distance, the textbook two-row version. Only ever asked about two short
 * strings, so the quadratic cost is beside the point.
 */
const distance = ( left: string, right: string ) => {
	let previous = Array.from( { length: right.length + 1 }, ( _, i ) => i );

	for ( let i = 1; i <= left.length; i++ ) {
		const current = [ i ];
		for ( let j = 1; j <= right.length; j++ ) {
			const substitution = previous[ j - 1 ]! + ( left[ i - 1 ] === right[ j - 1 ] ? 0 : 1 );
			current.push( Math.min( previous[ j ]! + 1, current[ j - 1 ]! + 1, substitution ) );
		}
		previous = current;
	}

	return previous[ right.length ]!;
};

/** Whether a guess names the word. */
export const isCorrect = ( guess: string, word: string ) => normalise( guess ) ===
	normalise( word );

/**
 * Whether a wrong guess is one slip from the word. Not offered for words of
 * three letters or fewer, where one letter off is most of the alphabet's other
 * three-letter words and "close" would tell the guesser nothing.
 */
export const isClose = ( guess: string, word: string ) => {
	const target = normalise( word );
	return target.length > 3 && distance( normalise( guess ), target ) === 1;
};

/**
 * The word's shape with its letters taken out: an underscore per letter, and
 * everything else — the space in "hot dog", the hyphen in "yo-yo" — left where
 * it is, so the guessers know how many words to look for.
 */
export const maskOf = ( word: string ) => word.replaceAll( /[a-z]/gi, "_" );

/** How many drawings the game runs to: every seat draws once per round. */
export const totalTurns = ( config: PictionaryConfig, context: GameContext ) =>
	config.rounds * context.players.length;

/** A seat's running total. Seats that have not scored have no entry. */
export const scoreOf = ( state: PictionaryState, playerId: PlayerId ) => state.scores[ playerId ] ??
	0;

/**
 * Deals the next drawer their words, drawn from what has not come up yet.
 *
 * Once the list runs dry it starts over rather than dealing short: a long game
 * at a big table can outlast it, and a repeat is a smaller harm than a drawer
 * with nothing to pick.
 */
export const dealChoices = ( state: PictionaryState, rng: Rng ) => {
	const used = new Set( state.used );
	const fresh = WORDS.filter( word => !used.has( word ) );
	const pool = fresh.length >= PICTIONARY_CHOICE_COUNT ? fresh : WORDS;
	return rng.shuffle( pool ).slice( 0, PICTIONARY_CHOICE_COUNT );
};

/**
 * Who draws after `playerId`. The engine's default order, named here because
 * the guessing window deals the next drawer their words before the engine has
 * moved the cursor, and the two have to agree on who that is.
 */
export const nextDrawer = ( context: GameContext, playerId: PlayerId ) => nextInOrder(
	context,
	playerId
);

/**
 * What a finished drawing scores. The order of the correct guesses is the whole
 * of it: first is worth the most, every later one a little less, down to a
 * floor. The drawer is paid for each seat their drawing got there, so a drawing
 * nobody could read scores nobody anything.
 */
export const awardsFor = ( round: Round ) => {
	const awards: Record<PlayerId, number> = {};

	round.correct.forEach( ( playerId, order ) => {
		awards[ playerId ] =
			Math.max( FIRST_GUESS_POINTS - GUESS_POINTS_STEP * order, MIN_GUESS_POINTS );
	} );

	if ( round.correct.length > 0 ) {
		awards[ round.drawer ] = DRAWER_POINTS * round.correct.length;
	}

	return awards;
};
