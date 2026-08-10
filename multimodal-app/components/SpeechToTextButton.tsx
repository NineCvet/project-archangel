import React, { useEffect, useRef, useState } from 'react';
import {
    Alert,
    Button,
    PermissionsAndroid,
    Platform,
    StyleSheet,
    Text,
    View,
} from 'react-native';
import {
    startListening,
    stopListening,
    destroy,
    addEventListener,
    removeAllListeners,
} from '@ascendtis/react-native-voice-to-text'; // 👈 your wrapper

// 💫 Define event constants locally since they're not exported
const VoiceToTextEvents = {
    START: 'onSpeechStart',
    END: 'onSpeechEnd',
    PARTIAL_RESULTS: 'onSpeechPartialResults',
    RESULTS: 'onSpeechResults',
    ERROR: 'onSpeechError',
} as const;

export function SpeechToTextButton() {
    const [isListening, setIsListening] = useState(false);
    const [transcript, setTranscript] = useState('');
    const processing = useRef(false);

    useEffect(() => {
        const startListener = addEventListener(VoiceToTextEvents.START, () => {
            console.log('🎤 Speech started');
            setIsListening(true);
        });

        const endListener = addEventListener(VoiceToTextEvents.END, () => {
            console.log('🛑 Speech ended');
            setIsListening(false);
        });

        const partialResultsListener = addEventListener(
            VoiceToTextEvents.PARTIAL_RESULTS,
            (event) => {
                console.log('⏳ Partial Results:', event);
                if (event?.value) setTranscript(event.value);
            }
        );

        const finalResultsListener = addEventListener(
            VoiceToTextEvents.RESULTS,
            (event) => {
                console.log('✅ Final Results:', event);
                if (event?.value) setTranscript(event.value);
            }
        );

        const errorListener = addEventListener(VoiceToTextEvents.ERROR, (event) => {
            console.warn('❌ Speech Error:', event.message);
            Alert.alert('Speech Error', event.message || 'Something went wrong');
            setIsListening(false);
        });

        return () => {
            startListener.remove();
            endListener.remove();
            partialResultsListener.remove();
            finalResultsListener.remove();
            errorListener.remove();
            destroy();
        };
    }, []);

    async function requestAudioPermission() {
        if (Platform.OS !== 'android') return true;

        try {
            const granted = await PermissionsAndroid.request(
                PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
                {
                    title: 'Microphone Permission',
                    message: 'We need access to your mic for speech recognition 💬',
                    buttonPositive: 'OK',
                    buttonNegative: 'Nope',
                }
            );
            return granted === PermissionsAndroid.RESULTS.GRANTED;
        } catch (err) {
            console.warn('Permission error:', err);
            return false;
        }
    }

    const toggleListening = async () => {
        if (processing.current) return;
        processing.current = true;

        try {
            if (!isListening) {
                const hasPermission = await requestAudioPermission();
                if (!hasPermission) {
                    Alert.alert('Permission needed', 'Please enable microphone access 🙏');
                    return;
                }

                setTranscript('');
                try {
                    await startListening();
                } catch (error: any) {
                    if (
                        error?.message?.includes('already in progress') ||
                        error?.toString()?.includes('already in progress')
                    ) {
                        console.warn('Already listening — reflecting state manually');
                        setIsListening(true);
                    } else {
                        throw error;
                    }
                }
            } else {
                await stopListening();
                setIsListening(false);
            }
        } catch (error: any) {
            console.error('Toggle listening error:', error);
            Alert.alert('Oops!', `Failed to toggle listening: ${error?.message || error}`);
        } finally {
            setTimeout(() => {
                processing.current = false;
            }, 500);
        }
    };

    return (
        <View style={styles.container}>
            <Button
                title={isListening ? '🛑 Stop Listening' : '🎙️ Start Listening'}
                onPress={toggleListening}
            />
            {transcript ? (
                <Text style={styles.transcript}>🗣️ {transcript}</Text>
            ) : (
                <Text style={styles.transcript}>Say something sweet 💕</Text>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        marginTop: 24,
        alignItems: 'center',
        padding: 16,
    },
    transcript: {
        marginTop: 12,
        fontStyle: 'italic',
        textAlign: 'center',
        fontSize: 16,
        color: '#333',
    },
});
