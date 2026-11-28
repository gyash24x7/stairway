import * as Exit from "effect/Exit";
import * as HashSet from "effect/HashSet";

import { useAtomSet, useAtomValue } from "@effect/atom-react";

import { cn } from "cn";
import { CheckIcon, PencilIcon } from "lucide-react";
import type { FormEvent } from "react";
import { lazy, Suspense, useState } from "react";

import type { PictionaryConfig, PictionaryView } from "@/games/pictionary/schema";
import { PICTIONARY_CLOSE, PICTIONARY_MISS } from "@/games/pictionary/schema";
import { useCanvasConnection } from "@/games/pictionary/ui/canvas";
import {
	autoPlayAtom,
	chooseAtom,
	guessAtom,
	rematchAtom,
	startGameAtom
} from "@/games/pictionary/ui/client";
import { Button } from "@/shared/primitives/button";
import { Input } from "@/shared/primitives/input";
import { toast } from "@/shared/primitives/sonner";
import { Spinner } from "@/shared/primitives/spinner";
import { causeMessage } from "@/shared/shell/errors";
import type { GameView, PlayerId, PlayerInfo } from "@/swish/schema";
import { AutoPlayInput, GameId } from "@/swish/schema";
import { ActionBar } from "@/swish/ui/action-bar";
import { GameInfo } from "@/swish/ui/game-info";
import { GameStandings } from "@/swish/ui/game-standings";
import { GameStatusPanel } from "@/swish/ui/game-status-panel";
import { RPlayerInfoStrip } from "@/swish/ui/player-info";
import { PlayerLobbyGrid } from "@/swish/ui/player-lobby";
import { RematchPanel } from "@/swish/ui/rematch";
import { AutoPlayToggle, StartGame } from "@/swish/ui/seat-controls";
import { StatBlock } from "@/swish/ui/stat-block";
import { TurnBanner } from "@/swish/ui/turn-banner";
import { TurnTimer } from "@/swish/ui/turn-timer";
import { activeFrame } from "@/swish/utils";


/** Excalidraw is the heaviest thing on any page here, so only this one loads it. */
const PictionaryBoard = lazy( async () => ( { default: ( await import( "@/games/pictionary/ui/board" ) ).PictionaryBoard } ) );

type Game = GameView<PictionaryView, PictionaryConfig>;

const firstName = ( player: PlayerInfo | undefined ) => player?.name.split( " " )[ 0 ]?.toUpperCase() ??
	"SOMEONE";

export type PictionaryGameViewProps = {
	readonly game: Game;
	readonly gameId: string;
	readonly me: PlayerId;
};

export function PictionaryGameView( { game, gameId, me }: PictionaryGameViewProps ) {
	const view = game.view;
	const connection = useCanvasConnection( gameId );

	const start = useAtomSet( startGameAtom, { mode: "promiseExit" } );
	const choose = useAtomSet( chooseAtom, { mode: "promiseExit" } );
	const setAutoPlay = useAtomSet( autoPlayAtom, { mode: "promiseExit" } );

	const starting = useAtomValue( startGameAtom ).waiting;
	const choosing = useAtomValue( chooseAtom ).waiting;
	const switching = useAtomValue( autoPlayAtom ).waiting;

	const params = { gameId: GameId.make( gameId ) };

	const isLobby = game.status === "CREATED" || game.status === "PLAYERS_READY";
	const isPlaying = game.status === "IN_PROGRESS";
	const isCompleted = game.status === "COMPLETED";

	const hasSeat = game.players[ me ] !== undefined;
	const autoPlaying = HashSet.has( game.runtime.autoPlay, me );
	const isDrawer = view.drawer === me;
	const drawer = view.drawer ? game.players[ view.drawer ] : undefined;
	const frame = activeFrame( game.context );

	const seats = game.context.players.flatMap( id => game.players[ id ]
		? [ game.players[ id ] ]
		: [] );

	const canChoose = isPlaying && isDrawer && view.phase === "choosing" && !autoPlaying;
	const canGuess = isPlaying &&
		hasSeat &&
		!isDrawer &&
		view.phase ===
		"drawing" &&
		!!frame?.pending.includes( me );

	return (
		<div className={ "flex w-full max-w-6xl flex-col items-center gap-3" }>
			<GameInfo
				id={ game.id }
				deadline={ game.runtime.deadline }
				spectators={ game.runtime.spectators }
				name={ "pictionary" }
				completed={ isCompleted }
				showChat={ seats.length > 1 }
				additionalInfo={ !isLobby && (
					<StatBlock label={ "DRAWING" }>
						{ Math.min( view.turn + 1, view.turns ) } / { view.turns }
					</StatBlock>
				) }
			/>

			{ isLobby && <PlayerLobbyGrid players={ seats } seats={ game.config.playerCount }/> }
			<GameStatusPanel
				status={ game.status }
				seated={ game.context.players.length }
				playerCount={ game.config.playerCount }
			>
				{ hasSeat && game.status === "PLAYERS_READY" && (
					<StartGame startGame={ () => void start( { params } ) } disabled={ starting }/>
				) }
			</GameStatusPanel>

			<GameStandings results={ game.results } players={ game.players } playerId={ me }/>
			<RematchPanel
				game={ "pictionary" }
				gameId={ game.id }
				status={ game.status }
				rematch={ game.runtime.rematch }
				seated={ hasSeat }
				rematchAtom={ rematchAtom }
			/>

			{ !isLobby && (
				<>
					<TurnBanner
						status={ game.status }
						players={ game.players }
						currentPlayer={ view.drawer }
						isMyTurn={ isDrawer && isPlaying }
						action={ view.phase === "choosing" ? "CHOOSING A WORD" : "DRAWING" }
					/>

					<WordBar game={ game } isDrawer={ isDrawer }/>

					{ view.phase === "choosing" && view.lastRound && (
						<Reveal game={ game }/>
					) }

					<div className={ "grid w-full grid-cols-1 gap-3 lg:grid-cols-[1fr_14rem]" }>
						<Suspense
							fallback={
								<div
									className={ "flex h-[60vh] min-h-80 items-center justify-center rounded-md border border-outline" }>
									<Spinner size={ "lg" }/>
								</div>
							}
						>
							<PictionaryBoard
								connection={ connection }
								turn={ view.turn }
								drawing={ view.phase === "drawing" }
								isDrawer={ isDrawer }
							/>
						</Suspense>
						<Scoreboard game={ game } me={ me }/>
					</div>
				</>
			) }

			{ isPlaying && hasSeat && (
				<ActionBar contentClassName={ "flex-col" }>
					{ canChoose && (
						<div className={ "flex flex-col items-center gap-2" }>
							<p className={ "text-xs text-muted-foreground" }>Pick a word to draw</p>
							<div className={ "flex flex-wrap justify-center gap-2" }>
								{ view.choices.map( word => (
									<Button
										key={ word }
										disabled={ choosing }
										onClick={ () => void choose( { params, payload: { word } } ).then( exit => {
											if ( Exit.isFailure( exit ) ) {
												toast.error( causeMessage( exit.cause ) );
											}
										} ) }
									>
										{ word.toUpperCase() }
									</Button>
								) ) }
							</div>
						</div>
					) }

					{ canGuess && <GuessBox gameId={ gameId } frameId={ frame?.id }/> }

					{ !canChoose && !canGuess && (
						<p className={ "text-xs text-muted-foreground" }>
							{ autoPlaying
								? "A bot is choosing your words. Take your seat back to draw."
								: isDrawer && view.phase === "drawing"
									? "Draw! The board is yours."
									: view.phase === "drawing"
										? "You got it! Watch the others catch up."
										: `Waiting for ${ firstName( drawer ) } to pick a word.` }
						</p>
					) }

					<AutoPlayToggle
						autoPlaying={ autoPlaying }
						setAutoPlay={ enabled => void setAutoPlay( {
							params,
							payload: AutoPlayInput.make( { enabled } )
						} ) }
						disabled={ switching }
					/>
				</ActionBar>
			) }
		</div>
	);
}

/**
 * The word, as this seat is allowed to see it — spelt out for the drawer and for
 * anybody who has guessed it, its shape for everybody else — and the drawing's
 * clock beside it.
 */
function WordBar( { game, isDrawer }: { game: Game; isDrawer: boolean } ) {
	const view = game.view;
	if ( view.phase !== "drawing" ) {
		return null;
	}

	return (
		<div
			className={ "flex w-full items-center justify-between gap-3 rounded-md border border-outline bg-surface px-4 py-2" }>
			<span className={ "text-xs text-muted-foreground" }>
				{ isDrawer ? "YOU ARE DRAWING" : view.word ? "YOU GOT IT" : "GUESS THE WORD" }
			</span>
			<span className={ "font-mono text-lg tracking-[0.3em] md:text-2xl" }>
				{ ( view.word ?? view.mask ).toUpperCase() }
			</span>
			<TurnTimer deadline={ game.runtime.interactionDeadline }/>
		</div>
	);
}

/** The drawing that just finished: what the word was, and who scored what from it. */
function Reveal( { game }: { game: Game } ) {
	const last = game.view.lastRound;
	if ( !last ) {
		return null;
	}

	const awards = Object.entries( last.awards ) as Array<[ PlayerId, number ]>;

	return (
		<div
			className={ "flex w-full flex-col items-center gap-1 rounded-md border border-outline bg-surface px-4 py-3 text-center" }>
			<span className={ "text-xs text-muted-foreground" }>
				{ firstName( game.players[ last.drawer ] ) } DREW
			</span>
			<span className={ "text-2xl font-semibold" }>{ last.word.toUpperCase() }</span>
			<span className={ "text-xs text-muted-foreground" }>
				{ awards.length === 0
					? "Nobody got it."
					: awards.map( ( [ playerId, points ] ) => `${ firstName( game.players[ playerId ] ) } +${ points }` )
						.join( " · " ) }
			</span>
		</div>
	);
}

/** Every seat's running total, with who is drawing and who has already got the word. */
function Scoreboard( { game, me }: { game: Game; me: PlayerId } ) {
	const view = game.view;
	const ranked = [ ...game.context.players ].sort( ( a, b ) => ( view.scores[ b ] ?? 0 ) -
		( view.scores[ a ] ?? 0 ) );

	return (
		<div className={ "flex flex-col gap-1 rounded-md border border-outline p-2" }>
			{ ranked.map( playerId => {
				const player = game.players[ playerId ];
				if ( !player ) {
					return null;
				}

				const solved = view.correct.includes( playerId );
				return (
					<div
						key={ playerId }
						className={ cn(
							"flex items-center justify-between gap-2 rounded-md px-2 py-1",
							solved && "bg-accent/30",
							playerId === me && "font-semibold"
						) }
					>
						<RPlayerInfoStrip player={ player }/>
						<span className={ "flex items-center gap-2 text-sm" }>
							{ view.drawer === playerId && <PencilIcon className={ "h-4 w-4" }/> }
							{ solved && <CheckIcon className={ "h-4 w-4" }/> }
							{ view.scores[ playerId ] ?? 0 }
						</span>
					</div>
				);
			} ) }
		</div>
	);
}

/**
 * Where a guesser types. A wrong guess comes back as a refusal and the box is
 * cleared for the next one; the server has already put it in the table chat.
 * A near miss is told to the guesser alone, and kept in the box to fix.
 */
function GuessBox( { gameId, frameId }: { gameId: string; frameId: string | undefined } ) {
	const [ text, setText ] = useState( "" );
	const [ feedback, setFeedback ] = useState<string>();
	const guess = useAtomSet( guessAtom, { mode: "promiseExit" } );
	const guessing = useAtomValue( guessAtom ).waiting;

	const submit = ( event: FormEvent ) => {
		event.preventDefault();
		const sent = text.trim();
		if ( sent === "" ) {
			return;
		}

		void guess( {
			params: { gameId: GameId.make( gameId ) },
			query: frameId ? { frame: frameId } : {},
			payload: { text: sent }
		} ).then( exit => {
			if ( Exit.isSuccess( exit ) ) {
				setText( "" );
				setFeedback( undefined );
				return;
			}

			const reason = causeMessage( exit.cause );
			if ( reason === PICTIONARY_MISS ) {
				setText( "" );
			} else if ( reason !== PICTIONARY_CLOSE ) {
				toast.error( reason );
			}
			setFeedback( reason === PICTIONARY_CLOSE ? `"${ sent }" is so close!` : reason ===
			PICTIONARY_MISS ? `Not "${ sent }".` : undefined );
		} );
	};

	return (
		<form onSubmit={ submit } className={ "flex w-full max-w-md flex-col gap-1" }>
			<div className={ "flex gap-2" }>
				<Input
					value={ text }
					onChange={ event => setText( event.target.value ) }
					placeholder={ "Type your guess" }
					maxLength={ 64 }
					autoFocus
					autoComplete={ "off" }
				/>
				<Button type={ "submit" } disabled={ guessing || text.trim() === "" }>GUESS</Button>
			</div>
			{ feedback && <p className={ "text-center text-xs text-muted-foreground" }>{ feedback }</p> }
		</form>
	);
}
