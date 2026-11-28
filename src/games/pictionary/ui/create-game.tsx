import { useAtomSet, useAtomValue } from "@effect/atom-react";

import { useState } from "react";

import {
	PICTIONARY_DRAW_SECONDS,
	PICTIONARY_MAX_PLAYER_COUNT,
	PICTIONARY_MAX_ROUNDS,
	PICTIONARY_MIN_PLAYER_COUNT
} from "@/games/pictionary/schema";
import { createGameAtom } from "@/games/pictionary/ui/client";
import { RadioSelect } from "@/shared/primitives/radio-select";
import { CreateGame } from "@/swish/ui/create-game";


const PLAYER_COUNTS = Array.from(
	{ length: PICTIONARY_MAX_PLAYER_COUNT - PICTIONARY_MIN_PLAYER_COUNT + 1 },
	( _, i ) => PICTIONARY_MIN_PLAYER_COUNT + i
);

const ROUNDS = Array.from( { length: PICTIONARY_MAX_ROUNDS }, ( _, i ) => i + 1 );

/** The lobby: how many seats, how many times round the table, how long a drawing. */
export function PictionaryCreateGame() {
	const [ playerCount, setPlayerCount ] = useState( 4 );
	const [ rounds, setRounds ] = useState( 2 );
	const [ drawSeconds, setDrawSeconds ] = useState<typeof PICTIONARY_DRAW_SECONDS[ number ]>( 80 );

	const create = useAtomSet( createGameAtom, { mode: "promise" } );
	const creating = useAtomValue( createGameAtom ).waiting;

	return (
		<CreateGame
			game={ "pictionary" }
			disabled={ creating }
			createGame={ ( { isPrivate } ) => create( {
				payload: { playerCount, rounds, drawSeconds, isPrivate }
			} ) }
		>
			<div className={ "flex flex-col gap-3" }>
				<label className={ "text-sm text-muted-foreground" }>Players</label>
				<RadioSelect
					options={ PLAYER_COUNTS }
					value={ playerCount }
					onChange={ v => v !== undefined && setPlayerCount( v ) }
					allowDeselect={ false }
				/>

				<label className={ "text-sm text-muted-foreground" }>Rounds</label>
				<RadioSelect
					options={ ROUNDS }
					value={ rounds }
					onChange={ v => v !== undefined && setRounds( v ) }
					allowDeselect={ false }
				/>

				<label className={ "text-sm text-muted-foreground" }>Seconds to draw</label>
				<RadioSelect
					options={ PICTIONARY_DRAW_SECONDS }
					value={ drawSeconds }
					onChange={ v => v !== undefined && setDrawSeconds( v ) }
					allowDeselect={ false }
				/>

				<p className={ "text-xs text-muted-foreground" }>
					{ playerCount * rounds } drawings, { drawSeconds } seconds each.
				</p>
			</div>
		</CreateGame>
	);
}
