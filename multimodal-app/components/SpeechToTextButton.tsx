import React, { useState } from 'react';
import { Button, StyleSheet, Text, View, Alert } from 'react-native';
import { startSpeechToText } from 'react-native-voice-to-text'; // Assuming you installed and configured this

export function SpeechToTextButton() {
    const [isListening, setIsListening] = useState(false);
    const [transcript, setTranscript] = useState('');

    const handlePress = async () => {
        if (isListening) {
            // For simplicity, just toggle off listening (stop functionality may need custom implementation)
            setIsListening(false);
        } else {
            try {
                const result = await startSpeechToText();
                setTranscript((result as { text: string }).text);
                setIsListening(true);
            } catch (error) {
                Alert.alert('Oops!', 'Failed to start speech recognition. Try again?');
            }
        }
    };

    return (
        <View style={styles.container}>
            <Button
                title={isListening ? 'Stop Listening' : 'Start Listening'}
                onPress={handlePress}
            />
            {transcript ? <Text style={styles.transcript}>{transcript}</Text> : null}
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        marginTop: 16,
        alignItems: 'center',
    },
    transcript: {
        marginTop: 12,
        fontStyle: 'italic',
        textAlign: 'center',
    },
});
