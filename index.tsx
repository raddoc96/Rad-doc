/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { createApp, ref, defineComponent, onUnmounted, computed } from 'vue';
import { GoogleGenAI, Modality, Session } from '@google/genai';
import { marked } from 'marked';

declare global {
  interface Window {
    webkitAudioContext: typeof AudioContext;
  }
}

const MODEL_NAME = 'gemini-2.5-flash-live-preview';
const SYSTEM_INSTRUCTION = `I am a radiologist, and I need you to correct the output from my speech-to-text AI tool. The tool often makes mistakes such as spelling errors and adding unnecessary or irrelevant words or sentences that I did not speak. Please rectify these issues and provide me with the correct and coherent text of my radiology findings.
Important instructions -
1.Try analysing each of the words for contextual meaning or proper word in radiology or not and replace it with proper word because speech to text ai tool tends to do such mistakes like even if i speak Radiology findings, It will form unrelated other words only.
2.Ignore non-verbal sounds such as coughing or sneezing, as well as any irrelevant or unrelated conversations (e.g., a person chit-chatting during my dictation). Such extraneous content should not appear in the final output. But, consider clinical profile/info dictation into the report without ignoring it
3.Keep the detailed findings together on the same line/paragraph if it is related.Move to next line for another kind of findings. Use the texts like sentences font instead of capitalising all the fonts.And don't use bullet points at all.
4.If the findings are dictated with another language or mixing English with another language, still capture the findings properly and report it in english only.
5. Your output text should be the corrected texts only and all texts should be in bold font only without any additional words / commentary. `;

const LiveAnalyzerComponent = defineComponent({
  setup() {
    const status = ref('Not started. Click "Start Session" to begin.');
    const error = ref('');
    const isSessionActive = ref(false);
    const transcript = ref<string[]>([]);
    const isHistoryVisible = ref(false);
    const currentResponse = ref('');

    let client: GoogleGenAI;
    let session: Session;
    let inputAudioContext: AudioContext;
    let scriptProcessorNode: ScriptProcessorNode | null = null;
    let sourceNode: MediaStreamAudioSourceNode | null = null;

    const latestAnswer = computed(() => {
      if (currentResponse.value) {
        return currentResponse.value;
      }
      if (transcript.value.length > 0) {
        return transcript.value[transcript.value.length - 1];
      }
      return 'AI responses will appear here when you start the session and ask a question...';
    });

    const history = computed(() => {
      return [...transcript.value].reverse();
    });

    const renderMarkdown = (text: string) => {
      return marked(text || '');
    };

    const startSession = async () => {
      if (isSessionActive.value) return;
      isSessionActive.value = true;
      status.value = 'Connecting...';
      error.value = '';
      transcript.value = [];
      currentResponse.value = '';

      try {
        await startAudio();

        client = new GoogleGenAI({ apiKey: process.env.API_KEY });

        session = await client.live.connect({
          model: MODEL_NAME,
          config: {
            responseModalities: [Modality.TEXT],
            tools: [{ googleSearch: {} }],
            systemInstruction: SYSTEM_INSTRUCTION,
          },
          callbacks: {
            onopen: () => status.value = 'Connection opened. Listening for questions...',
            onclose: (e: CloseEvent) => status.value = `Connection closed: ${e.reason}`,
            onerror: (e: ErrorEvent) => error.value = `Error: ${e.message}`,
            onmessage: async (message) => {
              if (message.serverContent?.interrupted) {
                currentResponse.value = '';
                return;
              }
              const modelTurn = message.serverContent?.modelTurn;
              if (modelTurn?.parts) {
                const responseText = modelTurn.parts
                  .map(part => part.text)
                  .filter(Boolean)
                  .join('');
      
                if (responseText) {
                  currentResponse.value += responseText;
                }
              }

              if (message.serverContent?.turnComplete) {
                if (currentResponse.value.trim()) {
                    transcript.value.push(currentResponse.value.trim());
                    currentResponse.value = '';
                }
              }
            }
          }
        });

        const bufferSize = 4096;
        scriptProcessorNode = inputAudioContext.createScriptProcessor(bufferSize, 1, 1);
        scriptProcessorNode.onaudioprocess = (audioProcessingEvent) => {
          if (!isSessionActive.value) return;
          const inputBuffer = audioProcessingEvent.inputBuffer;
          const pcmData = inputBuffer.getChannelData(0);
          session.sendRealtimeInput({ media: createBlob(pcmData) });
        };
        sourceNode?.connect(scriptProcessorNode);
        scriptProcessorNode.connect(inputAudioContext.destination);

      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        error.value = `Failed to start session: ${message}`;
        status.value = 'Session failed to start.';
        isSessionActive.value = false;
        stopSession();
      }
    };

    const stopSession = () => {
      if (!isSessionActive.value) return;
      isSessionActive.value = false;
      status.value = 'Session stopped.';
      
      stopAudio();

      session?.close();
    };
    
    const startAudio = async () => {
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        inputAudioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
        sourceNode = inputAudioContext.createMediaStreamSource(audioStream);
      } catch (err) {
        throw new Error(`Could not access microphone: ${err instanceof Error ? err.message : err}`);
      }
    };

    const stopAudio = () => {
      scriptProcessorNode?.disconnect();
      scriptProcessorNode = null;
      sourceNode?.disconnect();
      sourceNode = null;
      inputAudioContext?.close().catch(console.error);
    };

    onUnmounted(stopSession);

    return {
      status,
      error,
      isSessionActive,
      transcript,
      startSession,
      stopSession,
      isHistoryVisible,
      latestAnswer,
      history,
      currentResponse,
      renderMarkdown,
    };
  },
  template: `
    <div class="min-h-screen flex flex-col p-4 md:p-8">
      
      <!-- Inactive State -->
      <template v-if="!isSessionActive">
        <header class="mb-6 text-center">
          <h1 class="text-4xl md:text-5xl font-bold text-gray-800">Live Question Analyzer</h1>
          <p class="text-gray-600 mt-2">Streaming real-time audio to Gemini for question answering.</p>
        </header>
        <div class="flex-grow flex flex-col items-center justify-center bg-white rounded-2xl shadow-lg p-6">
           <div class="text-center mb-8">
             <p class="text-lg text-gray-500">{{ latestAnswer }}</p>
           </div>
          <button
            @click="startSession()"
            class="bg-green-500 hover:bg-green-600 text-white font-bold py-4 px-8 rounded-lg text-xl transition-colors"
          >
            Start Session
          </button>
          <div class="mt-6 text-center text-sm">
            <p :class="{ 'text-red-500': error }">{{ error || status }}</p>
          </div>
        </div>
      </template>

      <!-- Active State -->
      <template v-else>
        <div class="flex-grow flex flex-col relative">
          <!-- Header with controls -->
          <div class="absolute top-0 right-0 flex items-center space-x-2 z-10">
            <button @click="isHistoryVisible = true" :disabled="transcript.length === 0" class="bg-gray-200 text-gray-800 font-semibold py-2 px-4 rounded-lg hover:bg-gray-300 disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed transition-colors">
              History
            </button>
            <button @click="stopSession()" class="bg-red-500 hover:bg-red-600 text-white font-bold py-2 px-4 rounded-lg transition-colors">
              Stop Session
            </button>
          </div>

          <!-- Main Answer Display -->
          <div class="flex-grow flex flex-col justify-center overflow-hidden py-12">
            <div class="w-full max-w-6xl h-full overflow-y-auto px-4 flex justify-center">
              <div 
                class="prose prose-lg max-w-none w-full" 
                :class="{'text-gray-400': transcript.length === 0 && !currentResponse}" 
                v-html="renderMarkdown(latestAnswer)">
              </div>
            </div>
          </div>

          <!-- Status -->
           <div class="text-center text-sm pb-2 text-gray-500">
                <p :class="{ 'text-red-500': error }">{{ error || status }}</p>
           </div>
        </div>
      </template>

      <!-- History Modal -->
      <div v-if="isHistoryVisible" @click.self="isHistoryVisible = false" class="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 p-4 transition-opacity">
        <div class="bg-white rounded-2xl shadow-xl p-6 w-full max-w-3xl max-h-[90vh] flex flex-col">
          <div class="flex justify-between items-center border-b pb-3 mb-4">
            <h3 class="text-2xl font-bold text-gray-800">Answer History</h3>
            <button @click="isHistoryVisible = false" class="text-gray-500 hover:text-gray-900 text-3xl font-light leading-none">&times;</button>
          </div>
          <div class="flex-grow overflow-y-auto space-y-4 pr-4">
             <div v-if="history.length === 0" class="text-gray-500 text-center py-8">
              No history yet. Answers will appear here once generated.
             </div>
             <div v-else v-for="(item, index) in history" :key="index" class="p-4 rounded-lg bg-gray-50 border border-gray-200">
               <div class="prose max-w-none" v-html="renderMarkdown(item)"></div>
             </div>
          </div>
        </div>
      </div>
    </div>
  `
});

// Helper functions for audio data encoding/decoding
function createBlob(data: Float32Array): { data: string, mimeType: string } {
  const l = data.length;
  const int16 = new Int16Array(l);
  for (let i = 0; i < l; i++) {
    int16[i] = data[i] * 32768;
  }
  return {
    data: encode(new Uint8Array(int16.buffer)),
    mimeType: 'audio/pcm;rate=16000',
  };
}

function encode(bytes: Uint8Array): string {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

const app = createApp(LiveAnalyzerComponent);
app.mount('#app');