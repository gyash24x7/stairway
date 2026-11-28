import { useAuth } from "@/auth/ui/use-auth";
import { PictionaryCreateGame } from "@/games/pictionary/ui/create-game";
import { GameHomePage } from "@/swish/ui/game-home-page";


export function PictionaryHomePage() {
	const user = useAuth();
	return (
		<GameHomePage
			game={ "pictionary" }
			isLoggedIn={ !!user }
			createGame={ <PictionaryCreateGame/> }
			blurb={
				<>
					<p>
						Pictionary is the drawing-and-guessing party game. One player draws
						a secret word while everyone else races to guess what it is, and
						then the pencil passes to the next player round the table.
					</p>
					<p>
						The faster you guess, the more you score — and the drawer scores
						for every player their drawing gets there, so a clear sketch pays
						off for everyone.
					</p>
				</>
			}
			rules={
				<>
					<p className={ "mb-5" }>
						On your turn you are offered three words. Pick one, and the drawing
						starts: you have until the timer runs out to get the rest of the
						table to guess it. Pick quickly, too — if the choosing clock runs out,
						the first word is picked for you.
					</p>
					<p className={ "mb-5" }>
						Draw with lines, shapes and arrows. No letters, numbers or text —
						the board has no text tool, and anything that looks like writing is
						against the spirit of the game.
					</p>
					<p className={ "mb-5" }>
						Everyone else guesses by typing into the guess box. A wrong guess is
						shown to the table in the chat; a guess that is one letter off tells
						only you that you are close; and the right guess is never shown to
						anybody, so you keep the word to yourself once you have it.
					</p>
					<h2 className={ "text-xl font-semibold" }>SCORING</h2>
					<p className={ "mb-5" }>
						The first player to guess scores 10, the next 8, then 6, and every
						guess after that scores 4. The drawer scores 3 for each player who
						guessed. A drawing nobody guesses scores nothing for anyone.
					</p>
					<p className={ "mb-5" }>
						The drawing ends when everyone has guessed or the timer runs out.
						Every player draws once per round, and after the last round the
						highest score wins.
					</p>
				</>
			}
		/>
	);
}
