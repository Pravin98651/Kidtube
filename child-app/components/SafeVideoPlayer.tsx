import React, { useState, useCallback, useRef, useEffect } from 'react';
import { View, StyleSheet, useWindowDimensions, Platform, TouchableOpacity, Text } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import YoutubePlayer, { YoutubeIframeRef } from 'react-native-youtube-iframe';
import { isAllowedYoutubeEmbedUrl } from '../utils/videoHelpers';

interface SafeVideoPlayerProps {
  videoId: string;
  autoplay?: boolean;
  vertical?: boolean;
  mute?: boolean;
  containerWidth?: number;
  containerHeight?: number;
  onVideoEnd?: () => void;
}

export default function SafeVideoPlayer({
  videoId,
  autoplay = true,
  vertical = false,
  mute = false,
  containerWidth,
  containerHeight,
  onVideoEnd,
}: SafeVideoPlayerProps) {
  // On native, start false until onReady fires so playVideo() is guaranteed to run
  const [playing, setPlaying] = useState(Platform.OS === 'web' ? autoplay : false);
  const [ended, setEnded] = useState(false);
  const [isReady, setIsReady] = useState(false);
  const [playerKey, setPlayerKey] = useState(0);
  const [crashed, setCrashed] = useState(false);
  const playerRef = useRef<YoutubeIframeRef>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const { width, height } = useWindowDimensions();

  // Reset state cleanly when switching videoId
  useEffect(() => {
    setEnded(false);
    setCrashed(false);
    setIsReady(Platform.OS === 'web');
    setPlaying(Platform.OS === 'web' ? autoplay : false);
  }, [videoId, autoplay]);

  // Recover automatically if Android WebView renderer crashes (prevents permanent black screen)
  const recoverPlayer = useCallback(() => {
    setCrashed(false);
    setIsReady(false);
    setPlaying(false);
    setPlayerKey((k) => k + 1);
  }, []);

  // Sync play/pause & mute commands to the native web iframe via YouTube JS API
  useEffect(() => {
    if (Platform.OS !== 'web' || !iframeRef.current?.contentWindow) return;
    try {
      iframeRef.current.contentWindow.postMessage(
        JSON.stringify({ event: 'command', func: mute ? 'mute' : 'unMute', args: '' }),
        '*'
      );
    } catch {}
  }, [mute]);

  const toggleWebPlayback = () => {
    const next = !playing;
    setPlaying(next);
    if (iframeRef.current?.contentWindow) {
      try {
        iframeRef.current.contentWindow.postMessage(
          JSON.stringify({ event: 'command', func: next ? 'playVideo' : 'pauseVideo', args: '' }),
          '*'
        );
      } catch {}
    }
  };

  const onNativeReady = useCallback(() => {
    setIsReady(true);
    setCrashed(false);
    if (autoplay) {
      setPlaying(true);
    }
  }, [autoplay]);

  const onStateChange = useCallback(
    (state: string) => {
      if (state === 'ended') {
        if (vertical) {
          playerRef.current?.seekTo(0, true);
          setPlaying(true);
          setEnded(false);
        } else {
          setPlaying(false);
          setEnded(true);
        }
        onVideoEnd?.();
      }
      if (state === 'playing') {
        setEnded(false);
      }
    },
    [vertical, onVideoEnd]
  );

  const handleReplay = () => {
    setEnded(false);
    playerRef.current?.seekTo(0, true);
    setPlaying(true);
  };

  // Strict WebView navigation blocker for Android/iOS:
  // Blocks TOP-FRAME navigation to "Watch on YouTube", YouTube logo links, Share, More videos,
  // end-screen related videos, and external intents (vnd.youtube://, intent://).
  // Allows sub-frame media/seek/segment requests so skipping to the middle NEVER stalls or buffers forever.
  const handleShouldStartLoad = useCallback(
    (request: { url?: string; mainDocumentURL?: string; isTopFrame?: boolean }) => {
      if (request.isTopFrame === false) return true;
      const url = request.mainDocumentURL || request.url || '';
      return isAllowedYoutubeEmbedUrl(url, videoId);
    },
    [videoId]
  );

  // Also block window.open() and external <a> clicks inside the WebView
  const blockRedirectsScript = `
    (function() {
      try {
        window.open = function() { return null; };
        document.addEventListener('click', function(e) {
          var el = e.target;
          while (el && el.tagName !== 'A') el = el.parentElement;
          if (el && el.href) {
            var href = el.href;
            var isAllowed = href.indexOf('/embed/${videoId}') !== -1 ||
                            href.indexOf('lonelycpp.github.io/react-native-youtube-iframe') !== -1;
            if (!isAllowed) {
              e.preventDefault();
              e.stopPropagation();
              return false;
            }
          }
        }, true);
      } catch (err) {}
    })();
    true;
  `;

  let playerWidth: number;
  let playerHeight: number;

  if (vertical) {
    const targetH = containerHeight && containerHeight > 0 ? containerHeight : Math.round(height * 0.78);
    const maxW = containerWidth && containerWidth > 0 ? containerWidth : width;
    playerHeight = targetH;
    playerWidth = Platform.OS === 'web' ? Math.min(maxW, Math.round((targetH * 9) / 16)) : maxW;
  } else {
    playerWidth = Platform.OS === 'web' ? Math.min(width, 860) : width;
    playerHeight = Math.round((playerWidth * 9) / 16);
  }

  // Web: use a direct YouTube embed iframe with autoplay=1, enablejsapi=1, fs=1, and loop=1 for Shorts
  const embedParams = new URLSearchParams({
    autoplay: autoplay ? '1' : '0',
    mute: mute ? '1' : '0',
    rel: '0',
    modestbranding: '1',
    iv_load_policy: '3',
    playsinline: '1',
    fs: '1',
    enablejsapi: '1',
    controls: vertical ? '0' : '1',
    ...(vertical ? { loop: '1', playlist: videoId } : {}),
  });
  const embedUrl = `https://www.youtube.com/embed/${videoId}?${embedParams.toString()}`;

  return (
    <View style={[styles.container, { width: playerWidth, height: playerHeight }]}>
      {Platform.OS === 'web' ? (
        // @ts-ignore — iframe is valid on react-native-web
        <iframe
          ref={iframeRef}
          key={videoId}
          src={embedUrl}
          style={{
            width: playerWidth,
            height: playerHeight,
            border: 'none',
            display: 'block',
            backgroundColor: '#000',
          }}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
          allowFullScreen
          title="YouTube video player"
        />
      ) : crashed ? (
        <TouchableOpacity activeOpacity={0.9} onPress={recoverPlayer} style={styles.endScreenBlocker}>
          <View style={styles.replayBadge}>
            <Ionicons name="refresh" size={28} color="#FFFFFF" />
          </View>
          <Text style={styles.retryText}>Tap to reload video</Text>
        </TouchableOpacity>
      ) : (
        <YoutubePlayer
          key={`${videoId}-${playerKey}`}
          ref={playerRef}
          height={playerHeight}
          width={playerWidth}
          play={playing}
          mute={mute}
          videoId={videoId}
          forceAndroidAutoplay={true}
          onReady={onNativeReady}
          onChangeState={onStateChange}
          onError={() => {
            setCrashed(true);
          }}
          initialPlayerParams={{
            rel: false,
            modestbranding: true,
            preventFullScreen: false,
            iv_load_policy: 3,
            controls: vertical ? false : true,
            loop: vertical,
          }}
          webViewProps={{
            javaScriptEnabled: true,
            domStorageEnabled: true,
            cacheEnabled: true,
            allowsInlineMediaPlayback: true,
            mediaPlaybackRequiresUserAction: false,
            androidLayerType: 'hardware',
            renderToHardwareTextureAndroid: true,
            mixedContentMode: 'compatibility',
            setSupportMultipleWindows: false,
            allowsFullscreenVideo: true,
            originWhitelist: [
              'https://lonelycpp.github.io',
              'https://www.youtube.com',
              'https://www.youtube-nocookie.com',
              'https://*.googlevideo.com',
              'https://*.ytimg.com',
              'about:blank',
            ],
            onShouldStartLoadWithRequest: handleShouldStartLoad,
            onOpenWindow: () => {},
            onRenderProcessGone: () => {
              recoverPlayer();
              return true;
            },
            onContentProcessDidTerminate: () => {
              recoverPlayer();
            },
            injectedJavaScriptBeforeContentLoaded: blockRedirectsScript,
            injectedJavaScript: blockRedirectsScript,
          }}
        />
      )}

      {/* TOP BAR blocker: full-width on Shorts; left 70% on native regular videos
          to block title/channel link while keeping top-right Volume/CC/Settings clickable */}
      {vertical ? (
        <View style={[styles.touchBlocker, { top: 0, left: 0, right: 0, height: 60 }]} />
      ) : Platform.OS !== 'web' ? (
        <View style={[styles.touchBlocker, { top: 0, left: 0, width: Math.round(playerWidth * 0.7), height: 52 }]} />
      ) : null}

      {/* Center tap-to-pause/play overlay for Shorts */}
      {vertical && !ended && (
        <TouchableOpacity
          activeOpacity={1}
          onPress={Platform.OS === 'web' ? toggleWebPlayback : () => setPlaying((p) => !p)}
          style={[
            styles.centerTapZone,
            { top: 60, bottom: Math.round(playerHeight * 0.25), left: 0, right: 64 },
          ]}
        >
          {!playing && (
            <View style={styles.pausedBadge}>
              <Ionicons name="play" size={34} color="#FFFFFF" style={{ marginLeft: 4 }} />
            </View>
          )}
        </TouchableOpacity>
      )}

      {/* Surgical blocker: covers ONLY the "More videos" pill and "YouTube" /
          "Watch on YouTube" button in the bottom-right strip, leaving fullscreen,
          scrubber bar, play/pause, volume, CC, and settings clickable. */}
      <View
        style={[
          styles.touchBlocker,
          vertical
            ? {
                bottom: 0,
                right: 0,
                width: Math.round(playerWidth * 0.55),
                height: Math.round(playerHeight * 0.22),
              }
            : Platform.OS === 'web'
            ? {
                bottom: 0,
                right: 0,
                width: Math.round(playerWidth * 0.43),
                height: Math.round(playerHeight * 0.125),
              }
            : {
                bottom: 0,
                right: 0,
                width: Math.round(playerWidth * 0.52),
                height: Math.round(playerHeight * 0.18),
              },
        ]}
      />

      {/* END SCREEN BLOCKER (native) — tap to replay while blocking recommendations */}
      {Platform.OS !== 'web' && !vertical && ended && (
        <TouchableOpacity
          activeOpacity={0.9}
          onPress={handleReplay}
          style={styles.endScreenBlocker}
        >
          <View style={styles.replayBadge}>
            <Ionicons name="refresh" size={28} color="#FFFFFF" />
          </View>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#000',
    overflow: 'hidden',
    alignSelf: 'center',
    position: 'relative',
  },
  touchBlocker: {
    position: 'absolute',
    backgroundColor: 'transparent',
    zIndex: 999,
  },
  centerTapZone: {
    position: 'absolute',
    zIndex: 998,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pausedBadge: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: 'rgba(0,0,0,0.55)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  endScreenBlocker: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.85)',
    zIndex: 1000,
    justifyContent: 'center',
    alignItems: 'center',
  },
  replayBadge: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(255,255,255,0.18)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.45)',
  },
  retryText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
    marginTop: 10,
  },
});
