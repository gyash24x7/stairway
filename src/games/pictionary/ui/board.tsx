import "@excalidraw/excalidraw/index.css";
import {
	CaptureUpdateAction,
	Excalidraw,
	MainMenu,
	newElementWith,
	reconcileElements
} from "@excalidraw/excalidraw";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type {
	ExcalidrawElement,
	OrderedExcalidrawElement
} from "@excalidraw/excalidraw/element/types";
import type {
	AppState,
	ExcalidrawImperativeAPI,
	NormalizedZoomValue
} from "@excalidraw/excalidraw/types";
import type { RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

import type { CanvasElement } from "@/games/pictionary/canvas";
import { DRAWABLE_TYPES } from "@/games/pictionary/canvas";
import type { CanvasConnection } from "@/games/pictionary/ui/canvas";


/** How often the drawer's changes are flushed to the socket: twenty times a second. */
const FLUSH_EVERY = 50;

/**
 * The patch of canvas every board shows, in scene units, with its top-left
 * corner at the scene's origin.
 *
 * Every board frames exactly this rectangle and nothing else, so each player
 * sees the drawing at the same zoom relative to their screen. A board's zoom
 * is its width over `FRAME_WIDTH`, and its box keeps the frame's aspect ratio,
 * so a phone and a monitor show the same picture at different sizes. Nobody
 * can pan or zoom away from it, the drawer included: anything drawn outside
 * the frame is outside it for everybody.
 */
const FRAME_WIDTH = 1200;
const FRAME_HEIGHT = 900;

/** How far off a viewport may drift before it is snapped back, absorbing float noise. */
const VIEWPORT_TOLERANCE = 0.001;

/**
 * Excalidraw's chrome trimmed to a drawing board. What the props cannot turn off
 * is hidden here: the text tool (writing the word is the one thing a drawer may
 * not do), the "more tools" menu with its frames, embeds and AI, the library,
 * the main menu and the help button. Scoped under `.pictionary-board` so no
 * other page is touched.
 */
const BOARD_CSS = `
.pictionary-board .ToolIcon:has([data-testid="toolbar-text"]),
.pictionary-board .ToolIcon:has([data-testid="toolbar-image"]),
.pictionary-board .App-toolbar__extra-tools-trigger,
.pictionary-board .default-sidebar-trigger,
.pictionary-board .sidebar-trigger,
.pictionary-board .help-icon,
.pictionary-board .main-menu-trigger,
.pictionary-board .zoom-actions,
.pictionary-board .scroll-back-to-content,
.pictionary-board .ToolIcon:has([data-testid="toolbar-hand"]) {
	display: none !important;
}
`;

/**
 * The tools a drawer may hold. Anything else they reach — the text tool by its
 * shortcut, mostly — is swapped back for the pen.
 */
const ALLOWED_TOOLS: ReadonlySet<string> = new Set( [
	"freedraw",
	"eraser",
	"selection",
	"line",
	"arrow",
	"rectangle",
	"ellipse",
	"diamond",
	"laser"
] );

const isDrawable = ( element: ExcalidrawElement ) => DRAWABLE_TYPES.includes( element.type );

/** Strokes that arrived for a drawing before the board was ready to show them, by turn. */
type Held = Map<number, Array<CanvasElement>>;

/** Follows the theme class the app puts on `<body>`, so the board flips with the rest of the page. */
function useDarkTheme() {
	const read = () => document.body.classList.contains( "dark" );
	const [ dark, setDark ] = useState( read );

	useEffect( () => {
		const observer = new MutationObserver( () => setDark( read() ) );
		observer.observe( document.body, { attributes: true, attributeFilter: [ "class" ] } );
		return () => observer.disconnect();
	}, [] );

	return dark;
}

export type PictionaryBoardProps = {
	readonly connection: CanvasConnection | undefined;
	/** The game's count of finished drawings: the drawing under way, while one is. */
	readonly turn: number;
	/** Whether a drawing is under way right now. */
	readonly drawing: boolean;
	/** Whether this seat is the one drawing it. */
	readonly isDrawer: boolean;
};

/**
 * The drawing board, for the drawer and for everybody watching them.
 *
 * It shows one drawing at a time, and moves on when the next drawing *starts*
 * rather than when the last one ends, so the finished picture stays up while
 * the word is revealed and the next drawer chooses. Each drawing gets a sheet
 * of its own, remounted, so nothing of one picture can leak into the next.
 *
 * Loaded lazily (see `game-view.tsx`): Excalidraw is by far the largest thing
 * on any page here, and only this one needs it.
 */
export function PictionaryBoard( { connection, turn, drawing, isDrawer }: PictionaryBoardProps ) {
	const dark = useDarkTheme();

	// The drawing on screen. It only moves forward, and only when one starts —
	// adjusted during render, React's pattern for state that follows a prop.
	const [ shownTurn, setShownTurn ] = useState( drawing ? turn : turn - 1 );
	if ( drawing && turn > shownTurn ) {
		setShownTurn( turn );
	}

	// Kept above the sheets so it survives the remount between drawings: the
	// view and the socket race each other, and the first strokes of a drawing
	// can arrive before this client's view says it has begun.
	const held = useRef<Held>( new Map() );

	return (
		<div
			className={ "pictionary-board relative mx-auto w-full overflow-hidden rounded-md border border-outline" }
			style={ {
				aspectRatio: `${ FRAME_WIDTH } / ${ FRAME_HEIGHT }`,
				maxWidth: `calc(70vh * ${ FRAME_WIDTH / FRAME_HEIGHT })`
			} }
		>
			<style>{ BOARD_CSS }</style>
			<Sheet
				key={ shownTurn }
				connection={ connection }
				turn={ shownTurn }
				canDraw={ isDrawer && drawing && turn === shownTurn }
				dark={ dark }
				held={ held }
			/>
		</div>
	);
}

type SheetProps = {
	readonly connection: CanvasConnection | undefined;
	readonly turn: number;
	readonly canDraw: boolean;
	readonly dark: boolean;
	readonly held: RefObject<Held>;
};

/**
 * One drawing. The drawer's is editable and streams what changes; everybody
 * else's is in view mode and folds in what arrives. Elements are reconciled the
 * way Excalidraw's own collaboration does it, by `version`, so a batch that
 * arrives twice or out of order can never undo a newer stroke.
 */
function Sheet( { connection, turn, canDraw, dark, held }: SheetProps ) {
	const [ api, setApi ] = useState<ExcalidrawImperativeAPI>();

	// What the drawer has sent, by element id, and what is waiting to go.
	const sent = useRef( new Map<string, number>() );
	const pending = useRef( new Map<string, ExcalidrawElement>() );
	const timer = useRef<ReturnType<typeof setTimeout>>( undefined );

	// The zoom that fits the frame to this board's width. Tracked as the box
	// resizes, so a rotated phone or a resized window keeps the same picture.
	const box = useRef<HTMLDivElement>( null );
	const [ zoom, setZoom ] = useState( 1 );
	useEffect( () => {
		const element = box.current;
		if ( !element ) {
			return;
		}
		const observer = new ResizeObserver( ( [ entry ] ) => {
			if ( entry && entry.contentRect.width > 0 ) {
				setZoom( entry.contentRect.width / FRAME_WIDTH );
			}
		} );
		observer.observe( element );
		return () => observer.disconnect();
	}, [] );

	/** Puts the viewport back on the frame: origin at the top-left corner, zoomed to fit. */
	const lock = useCallback( () => {
		api?.updateScene( {
			appState: { scrollX: 0, scrollY: 0, zoom: { value: zoom as NormalizedZoomValue } },
			captureUpdate: CaptureUpdateAction.NEVER
		} );
	}, [ api, zoom ] );

	useEffect( lock, [ lock ] );

	// Excalidraw pans on a drag in view mode and on the wheel, and zooms on a
	// pinch or ctrl-wheel. None of that is turned off by a prop, so every move
	// away from the frame is undone as soon as it is reported.
	const onScrollChange = ( scrollX: number, scrollY: number, current: { value: number } ) => {
		const drifted = Math.abs( scrollX ) > VIEWPORT_TOLERANCE
			|| Math.abs( scrollY ) > VIEWPORT_TOLERANCE
			|| Math.abs( current.value - zoom ) > VIEWPORT_TOLERANCE;
		if ( drifted ) {
			lock();
		}
	};

	const fold = useCallback( ( elements: ReadonlyArray<CanvasElement> ) => {
		if ( !api || elements.length === 0 ) {
			return;
		}

		const remote = elements as unknown as ReadonlyArray<RemoteExcalidrawElement>;
		api.updateScene( {
			elements: reconcileElements(
				api.getSceneElementsIncludingDeleted(),
				remote,
				api.getAppState()
			),
			captureUpdate: CaptureUpdateAction.NEVER
		} );
	}, [ api ] );

	// Once Excalidraw is up, play whatever arrived for this drawing before it
	// was. A drawer who reloaded gets their own picture back this way, from the
	// server's snapshot.
	useEffect( () => {
		if ( !api ) {
			return;
		}

		const early = held.current.get( turn );
		held.current.forEach( ( _, key ) => {
			if ( key <= turn ) {
				held.current.delete( key );
			}
		} );
		if ( early ) {
			fold( early );
		}
	}, [ api, turn, held, fold ] );

	const flush = useCallback( () => {
		timer.current = undefined;
		const batch = [ ...pending.current.values() ];
		pending.current.clear();
		for ( const element of batch ) {
			sent.current.set( element.id, element.version );
		}
		connection?.draw( turn, batch as unknown as ReadonlyArray<CanvasElement> );
	}, [ connection, turn ] );

	const queue = useCallback( ( elements: ReadonlyArray<ExcalidrawElement> ) => {
		for ( const element of elements ) {
			if ( isDrawable( element ) && ( sent.current.get( element.id ) ?? -1 ) < element.version ) {
				pending.current.set( element.id, element );
			}
		}
		if ( pending.current.size > 0 && timer.current === undefined ) {
			timer.current = setTimeout( flush, FLUSH_EVERY );
		}
	}, [ flush ] );

	useEffect( () => () => clearTimeout( timer.current ), [] );

	useEffect( () => connection?.onElements( ( frameTurn, elements, snapshot ) => {
		if ( frameTurn < turn ) {
			return;
		}

		if ( frameTurn > turn || !api ) {
			held.current.set( frameTurn, [ ...held.current.get( frameTurn ) ?? [], ...elements ] );
			return;
		}

		if ( canDraw && snapshot ) {
			// The socket reopened mid-drawing, and the server may have lost the
			// scene with it. The drawer sends all of it back; whatever the server
			// already had is dropped there by version.
			sent.current.clear();
			queue( api.getSceneElementsIncludingDeleted() );
			return;
		}

		if ( !canDraw ) {
			fold( elements );
		}
	} ), [ connection, turn, canDraw, api, held, fold, queue ] );

	// The pen is in hand the moment the drawing starts.
	useEffect( () => {
		if ( canDraw ) {
			api?.setActiveTool( { type: "freedraw" } );
		}
	}, [ canDraw, api ] );

	const onChange = ( elements: ReadonlyArray<OrderedExcalidrawElement>, appState: AppState ) => {
		if ( !canDraw || !api ) {
			return;
		}

		if ( !ALLOWED_TOOLS.has( appState.activeTool.type ) ) {
			api.setActiveTool( { type: "freedraw" } );
		}

		// Text reached anyway — by double-clicking the canvas, which no prop turns
		// off — is struck out before it is sent. The server drops it regardless,
		// so this is about the drawer's own board, not about trust.
		const written = elements.filter( element => !element.isDeleted && !isDrawable( element ) );
		if ( written.length > 0 ) {
			const struck = new Set( written.map( element => element.id ) );
			api.updateScene( {
				elements: elements.map( element => struck.has( element.id )
					? newElementWith( element, { isDeleted: true } )
					: element ),
				appState: { editingTextElement: null },
				captureUpdate: CaptureUpdateAction.NEVER
			} );
			return;
		}

		// The stroke still being drawn lives outside the scene until the pointer
		// lifts. Sending it as it grows is what makes the drawing live.
		queue( appState.newElement ? [ ...elements, appState.newElement ] : elements );
	};

	const clear = () => {
		if ( !api ) {
			return;
		}
		api.updateScene( {
			elements: api.getSceneElementsIncludingDeleted().map( element => element.isDeleted
				? element
				: newElementWith( element, { isDeleted: true } ) ),
			captureUpdate: CaptureUpdateAction.IMMEDIATELY
		} );
	};

	return (
		<div ref={ box } className={ "absolute inset-0" }>
			<Excalidraw
				excalidrawAPI={ setApi }
				onChange={ onChange }
				onScrollChange={ onScrollChange }
				onPaste={ () => false }
				viewModeEnabled={ !canDraw }
				zenModeEnabled={ !canDraw }
				theme={ dark ? "dark" : "light" }
				aiEnabled={ false }
				detectScroll={ false }
				handleKeyboardGlobally={ false }
				renderTopRightUI={ () => canDraw
					? (
						<button
							type={ "button" }
							onClick={ clear }
							className={ "rounded-md border border-outline bg-surface px-3 py-1 text-xs" }
						>
							CLEAR
						</button>
					)
					: null }
				UIOptions={ {
					canvasActions: {
						changeViewBackgroundColor: false,
						clearCanvas: false,
						export: false,
						loadScene: false,
						saveAsImage: false,
						saveToActiveFile: false,
						toggleTheme: false
					},
					tools: { image: false }
				} }
			>
				<MainMenu/>
			</Excalidraw>
		</div>
	);
}
