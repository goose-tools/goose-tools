// The page script, served by the package at /_gt/s.js (same origin as the site) and posting to /_gt/e.
//
// One script for what the WordPress plugin does with two: visitor insights (goose-tools/assets/insights.js) and
// Speed check (goose-tools/assets/speed.js). It sends one beacon per page view, when the page is first hidden, with
// both scripts' fields:
// - insights.js: p (path), r (path of the page on this site that linked here) or h (host of another site),
//   s (utm_source, at most 64 characters), d (screen class m, t or d from the viewport width);
// - speed.js: l (LCP, ms), e (LCP element type), i (INP, ms), c (CLS, thousandths), t (TTFB, ms), and k (page kind,
//   from an optional data-kind attribute on the script tag; the server picks one when it is missing);
// - attribution (spec/standalone-deep-dives.md, with the speed fields): a (1 when the browser names scripts, Chrome and
//   Edge), s[] (the 6 scripts with the most time in long frames, "<ms> <address>"), x[] (the 3 with the most time in
//   the tap or click that set INP), f[] (the 6 files or hosts that took the most time before LCP), q[] (the 6 data
//   call addresses with the most time, "<ms> <calls> <address>"). The Pro plugin's speed-attribution.js names scripts
//   the same way. Addresses: a path on this site, //host elsewhere (//host/path for data calls), 'inline' for
//   code in the page itself, 'html' for waiting on the page's HTML. Never a query string or hash. Data call paths have
//   each part with a digit (other than a version such as v1 or v2.1), an @ or over 16 characters replaced by :id.
//   Hosts the server would refuse (IPv6, underscores, a trailing dot, over 100 characters) are left out. When the
//   beacon would pass 4,000 characters, the last attribution entries are left out, so the view itself always fits.
//
// Differences from the plugin's scripts, because the package runs on sites that are not WordPress:
// - The view is sent when the page is first hidden (spec/standalone.md section 4), not when it is shown as
//   insights.js does. A view counts only if the page was shown at some point, as insights.js waits for that.
// - In-page navigation (history.pushState, history.replaceState, popstate) to another path ends the view: it is sent,
//   and a new view starts with the previous path as its same-site referrer, as a link would give. A change of query
//   string or hash only is not a new page: routers call replaceState for those, and on load.
// - Speed fields are sent only for the first view of a page load. LCP and TTFB are defined for a document load only,
//   so a view after in-page navigation has none, and INP and CLS are kept with that first view as speed.js does.
// - Speed fields are left out when the page did not answer 200 (the plugin measures only pages that answered 200,
//   Speed\Kinds::recordable()), where the browser reports the status (responseStatus).
// - No WordPress pieces: no signed-in body class (the server drops the owner's own views by the dashboard's session
//   cookie name instead, see collect.js), no multisite ID (b), no extension hooks (f, goosetoolsSpeedExtra).
//
// Kept from the plugin's scripts: automated browsers (navigator.webdriver) are skipped; a prerendered or background
// page counts only once it is shown; a page restored from the back-forward cache is a new view. Never read or sent:
// cookies, storage, identifiers, form contents, element text, query strings other than utm_source, the user agent.
//
// Global Privacy Control (navigator.globalPrivacyControl): this script stores nothing on the device, with or without
// it. It sends counts only, with no identifier, so there is nothing to opt out of on the device.
//
// Fails open: the whole script and every handler it adds are wrapped, so a missing API or an error never reaches the
// page. Wrapped history methods call the page's own method first and return its result unchanged.

export const BEACON_JS = `/*
 * Goose Tools: one count per page view, sent when the page is first hidden, with its speed on the first view of a
 * page load. Specs: LCP https://w3c.github.io/largest-contentful-paint/ ; INP https://w3c.github.io/event-timing/ and
 * https://web.dev/articles/inp (longest interaction, one ignored per 50) ; CLS https://wicg.github.io/layout-instability/
 * and https://web.dev/articles/cls (largest session window: gaps under 1 s, at most 5 s) ; TTFB
 * https://w3c.github.io/navigation-timing/ . Never reads or sends cookies, storage, identifiers, form contents, element
 * text, query strings other than utm_source, or the user agent. Stores nothing on the device.
 */
try {
	( function ( w, d, n ) {
		var U = w.URLSearchParams;
		var loc = w.location;
		if ( n.webdriver || ! U || ! loc ) {
			return;
		}
		var E = '/_gt/e';
		var perf = w.performance;
		var P = w.PerformanceObserver;
		var me = d.currentScript;
		var kind = ( me && me.dataset && me.dataset.kind ) || '';
		var nav = perf && perf.getEntriesByType ? perf.getEntriesByType( 'navigation' )[ 0 ] : null;
		var act = ( nav && nav.activationStart ) || 0;
		var late = ! d.prerendering && d.visibilityState === 'hidden'; // Opened in the background: LCP would count time nobody saw.
		var bad = nav && typeof nav.responseStatus === 'number' && nav.responseStatus > 0 && nav.responseStatus !== 200;
		var lcp, cls = -1, win = 0, first = 0, last = 0, ints = {}, view;
		var page = loc.origin + loc.pathname, frames = [], files = [], named = false, seen = {};

		function safe( fn ) {
			return function ( e ) {
				try {
					fn( e );
				} catch ( x ) {}
			};
		}
		function on( t, type, fn, o ) {
			if ( t && t.addEventListener ) {
				t.addEventListener( type, safe( fn ), o );
			}
		}
		function visible() {
			return ! d.prerendering && d.visibilityState !== 'hidden';
		}
		function tag() {
			var s = new U( loc.search ).get( 'utm_source' );
			return s ? s.slice( 0, 64 ) : '';
		}
		// A view: its path, referrer (r, a path of this site, or h, another site's host), tag, and whether it was shown.
		function begin( r, h, s, hard ) {
			view = { p: loc.pathname, r: r, h: h, s: s, hard: hard, shown: visible(), sent: 0 };
		}
		function landed( hard ) {
			var r = '', h = '', u;
			try {
				if ( d.referrer ) {
					u = new URL( d.referrer );
					if ( u.host === loc.host ) {
						r = u.pathname;
					} else if ( u.hostname ) {
						h = u.hostname;
					}
				}
			} catch ( e ) {}
			begin( r, h, tag(), hard );
		}

		function observe( type, fn, more ) {
			if ( ! P || ! P.supportedEntryTypes || P.supportedEntryTypes.indexOf( type ) < 0 ) {
				return false;
			}
			try {
				var o = { type: type, buffered: true }, k;
				for ( k in more ) {
					o[ k ] = more[ k ];
				}
				new P( safe( function ( list ) {
					list.getEntries().forEach( fn );
				} ) ).observe( o );
				return true;
			} catch ( e ) {
				return false;
			}
		}
		function event( e ) {
			var x = e.interactionId && ( ints[ e.interactionId ] = ints[ e.interactionId ] || { s: e.startTime, d: 0 } );
			if ( x && e.duration > x.d ) {
				x.d = e.duration;
				x.s = e.startTime;
			}
		}
		if ( perf && ! bad ) {
			observe( 'largest-contentful-paint', function ( e ) {
				lcp = e;
			} );
			if ( observe( 'layout-shift', function ( e ) {
				if ( e.hadRecentInput ) {
					return;
				}
				if ( win && e.startTime - last < 1000 && e.startTime - first < 5000 ) {
					win += e.value;
				} else {
					win = e.value;
					first = e.startTime;
				}
				last = e.startTime;
				cls = Math.max( cls, win );
			} ) ) {
				cls = Math.max( cls, 0 );
			}
			observe( 'event', event, { durationThreshold: 16 } );
			observe( 'first-input', event );
			named = observe( 'long-animation-frame', function ( f ) {
				if ( frames.length < 500 ) {
					frames.push( f );
				}
			} );
			observe( 'resource', function ( r ) {
				if ( files.length < 500 ) {
					files.push( r );
				}
			} );
		}

		// An address as sent: a path on this site, //host/path elsewhere (//host with only), 'inline' for the page itself.
		// '' for anything else, and for the script's own files under /_gt/. clean: a data call, whose path parts with a
		// digit (other than a version), an @ or over 16 characters become :id (they can carry user IDs or tokens).
		function addr( s, only, clean ) {
			var m = s + '|' + ( only ? 1 : 0 ) + ( clean ? 1 : 0 );
			if ( ! seen.hasOwnProperty( m ) ) {
				seen[ m ] = address( s, only, clean );
			}
			return seen[ m ];
		}
		function address( s, only, clean ) {
			try {
				var u = new URL( s ), p;
				if ( u.protocol !== 'https:' && u.protocol !== 'http:' ) {
					return '';
				}
				if ( u.origin + u.pathname === page && ! clean ) {
					return 'inline';
				}
				p = u.pathname.replace( /^[/]+/, '/' );
				if ( clean ) {
					p = p.split( '/' ).map( function ( x ) {
						return x.length > 16 || /@|%40/i.test( x ) || ( /[0-9]/.test( x ) && ! /^v[0-9]+([.][0-9]+)*$/.test( x ) ) ? ':id' : x;
					} ).join( '/' );
				}
				if ( u.host === loc.host ) {
					return p.indexOf( '/_gt/' ) === 0 ? '' : p.slice( 0, 120 );
				}
				if ( u.hostname.length > 100 || ! /^[a-z0-9]([a-z0-9-]*[a-z0-9])?([.][a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test( u.hostname ) ) {
					return '';
				}
				return ( '//' + u.hostname + ( only ? '' : p ) ).slice( 0, 120 );
			} catch ( e ) {
				return '';
			}
		}
		// The entries with the most time, as "<ms> <address>" (or "<ms> <calls> <address>").
		function best( t, max ) {
			var out = [], k;
			for ( k in t ) {
				if ( t[ k ][ 0 ] >= 0.5 ) {
					out.push( [ Math.min( Math.round( t[ k ][ 0 ] ), 60000 ) ].concat( t[ k ][ 1 ] ? [ Math.min( t[ k ][ 1 ], 10000 ) ] : [] ).concat( [ k ] ) );
				}
			}
			return out.sort( function ( a, b ) {
				return b[ 0 ] - a[ 0 ];
			} ).slice( 0, max ).map( function ( a ) {
				return a.join( ' ' );
			} );
		}
		// The scripts that ran longest in these frames (scripts over 5 ms, as speed-attribution.js).
		function tops( list, max ) {
			var t = {}, k;
			list.forEach( function ( f ) {
				( f.scripts || [] ).forEach( function ( s ) {
					k = s.duration > 5 && addr( s.sourceURL, true );
					if ( k ) {
						t[ k ] = t[ k ] || [ 0 ];
						t[ k ][ 0 ] += s.duration;
					}
				} );
			} );
			for ( k in t ) {
				if ( t[ k ][ 0 ] <= 5.5 ) {
					delete t[ k ];
				}
			}
			return best( t, max );
		}
		// Time before LCP, split moment by moment: a running script takes the moment; else the files downloading share
		// it equally; else the page's HTML has it; else nothing is named (the browser drawing the page). Files and calls elsewhere
		// count by host. Data calls on this site count by their cleaned path, as in calls().
		function before( end ) {
			var items = [], cuts = [ act, end ], t = {}, i, j, a, b, mid, run, dl, html, x;
			frames.forEach( function ( f ) {
				( f.scripts || [] ).forEach( function ( s ) {
					var k = addr( s.sourceURL, true );
					if ( k && s.startTime < end && s.startTime + s.duration > act ) {
						items.push( [ s.startTime, s.startTime + s.duration, k, 0 ] );
					}
				} );
			} );
			files.forEach( function ( r ) {
				var call = r.initiatorType === 'fetch' || r.initiatorType === 'xmlhttprequest', k = addr( r.name, true, call );
				if ( k && k !== 'inline' && r.startTime < end && r.responseEnd > act ) {
					items.push( [ r.startTime, r.responseEnd, k, 1 ] );
				}
			} );
			if ( nav && nav.responseEnd > act ) {
				items.push( [ 0, nav.responseEnd, 'html', 2 ] );
			}
			items = items.slice( 0, 400 );
			items.forEach( function ( y ) {
				cuts.push( y[ 0 ], y[ 1 ] );
			} );
			cuts = cuts.filter( function ( c ) {
				return c >= act && c <= end;
			} ).sort( function ( p, q ) {
				return p - q;
			} );
			for ( i = 1; i < cuts.length; i++ ) {
				a = cuts[ i - 1 ];
				b = cuts[ i ];
				if ( b <= a ) {
					continue;
				}
				mid = ( a + b ) / 2;
				run = [];
				dl = [];
				html = 0;
				for ( j = 0; j < items.length; j++ ) {
					x = items[ j ];
					if ( x[ 0 ] <= mid && x[ 1 ] > mid ) {
						if ( x[ 3 ] === 0 ) {
							run.push( x[ 2 ] );
						} else if ( x[ 3 ] === 1 ) {
							dl.push( x[ 2 ] );
						} else {
							html = 1;
						}
					}
				}
				run = run.length ? run : dl.length ? dl : html ? [ 'html' ] : [];
				for ( j = 0; j < run.length; j++ ) {
					t[ run[ j ] ] = t[ run[ j ] ] || [ 0 ];
					t[ run[ j ] ][ 0 ] += ( b - a ) / run.length;
				}
			}
			return best( t, 6 );
		}
		// Data calls (fetch and XMLHttpRequest), added up by cleaned address.
		function calls() {
			var t = {};
			files.forEach( function ( r ) {
				var k = ( r.initiatorType === 'fetch' || r.initiatorType === 'xmlhttprequest' ) && addr( r.name, false, true );
				if ( k ) {
					t[ k ] = t[ k ] || [ 0, 0 ];
					t[ k ][ 0 ] += r.duration;
					t[ k ][ 1 ]++;
				}
			} );
			return best( t, 6 );
		}
		// The attribution fields, all or none.
		function attribution( f, x, l ) {
			var add = [ [ 'a', named ? '1' : '0' ] ];
			try {
				if ( named ) {
					tops( frames, 6 ).forEach( function ( v ) {
						add.push( [ 's[]', v ] );
					} );
					if ( x ) {
						tops( frames.filter( function ( fr ) {
							return fr.startTime < x.s + x.d && fr.startTime + fr.duration > x.s;
						} ), 3 ).forEach( function ( v ) {
							add.push( [ 'x[]', v ] );
						} );
					}
				}
				if ( l ) {
					before( lcp.startTime ).forEach( function ( v ) {
						add.push( [ 'f[]', v ] );
					} );
				}
				calls().forEach( function ( v ) {
					add.push( [ 'q[]', v ] );
				} );
			} catch ( e ) {
				return;
			}
			// The view must always fit the server's limit (4,096 bytes): leave out the last entries until it does.
			while ( add.length > 1 && ( f.toString() + '&' + new U( add ).toString() ).length > 4000 ) {
				add.pop();
			}
			add.forEach( function ( v ) {
				f.append( v[ 0 ], v[ 1 ] );
			} );
		}

		// The speed fields of the first view of a page load (speed.js).
		function speed( f ) {
			var all = [], k, x, el, any = 0, l = 0;
			if ( bad ) {
				return;
			}
			if ( lcp && ! late ) {
				f.set( 'l', String( Math.round( Math.max( lcp.startTime - act, 0 ) ) ) );
				l = 1;
				el = lcp.element && lcp.element.tagName;
				f.set( 'e', lcp.url ? ( el === 'VIDEO' ? 'video' : 'img' ) : 'text' );
				any = 1;
			}
			for ( k in ints ) {
				all.push( ints[ k ] );
			}
			if ( all.length ) {
				all.sort( function ( a, b ) {
					return b.d - a.d;
				} );
				x = all[ Math.min( all.length - 1, Math.floor( ( perf.interactionCount || all.length ) / 50 ) ) ];
				f.set( 'i', String( Math.round( x.d ) ) );
				any = 1;
			}
			if ( cls >= 0 ) {
				f.set( 'c', String( Math.round( cls * 1000 ) ) );
				any = 1;
			}
			if ( nav && nav.responseStart > 0 ) {
				f.set( 't', String( Math.round( Math.max( nav.responseStart - act, 0 ) ) ) );
				any = 1;
			}
			if ( any && kind ) {
				f.set( 'k', String( kind ) );
			}
			if ( any ) {
				attribution( f, x, l );
			}
		}

		function send() {
			var v = view, f, x;
			if ( ! v || v.sent || ! v.shown ) {
				return;
			}
			v.sent = 1;
			f = new U();
			x = w.innerWidth || ( d.documentElement && d.documentElement.clientWidth ) || 0;
			f.set( 'p', v.p );
			if ( v.r ) {
				f.set( 'r', v.r );
			} else if ( v.h ) {
				f.set( 'h', v.h );
			}
			if ( v.s ) {
				f.set( 's', v.s );
			}
			f.set( 'd', x < 768 ? 'm' : x < 1024 ? 't' : 'd' );
			if ( v.hard ) {
				speed( f );
			}
			if ( ! ( n.sendBeacon && n.sendBeacon( E, f ) ) && w.fetch ) {
				w.fetch( E, { method: 'POST', body: f, keepalive: true } ).catch( function () {} );
			}
		}

		// In-page navigation to another path: send this view, start the next one. A view nobody saw (a redirect in a
		// background tab) passes its referrer and tag on, so the visit keeps its source.
		function moved() {
			var v = view;
			if ( ! v || loc.pathname === v.p ) {
				return;
			}
			if ( ! v.sent && ! v.shown ) {
				begin( v.r, v.h, v.s, false );
				return;
			}
			send();
			begin( v.p, '', tag(), false );
		}

		landed( true );
		on( d, 'visibilitychange', function () {
			if ( d.visibilityState === 'hidden' ) {
				send();
			} else if ( view ) {
				view.shown = true;
			}
		} );
		if ( d.prerendering ) {
			on( d, 'prerenderingchange', function () {
				if ( view ) {
					view.shown = true;
				}
			}, { once: true } );
		}
		on( w, 'pagehide', send );
		// A page restored from the back-forward cache is viewed again, as it would be when loaded anew.
		on( w, 'pageshow', function ( e ) {
			if ( e && e.persisted ) {
				landed( false );
			}
		} );
		var hist = w.history;
		[ 'pushState', 'replaceState' ].forEach( function ( m ) {
			var own = hist && hist[ m ];
			if ( typeof own !== 'function' ) {
				return;
			}
			hist[ m ] = function () {
				var r = own.apply( this, arguments );
				safe( moved )();
				return r;
			};
		} );
		on( w, 'popstate', moved );
	} )( window, document, navigator );
} catch ( e ) {}
`;
