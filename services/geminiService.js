
import { GoogleGenAI } from "@google/genai";
import { GEMINI_TEXT_MODEL_NAME, GEMINI_IMAGE_MODEL_NAME } from '../constants.js';
// Types are now in types.js as comments, not directly usable for type checking in JS

const BAD_FORMAT_MESSAGE = '모델 응답이 올바른 형식이 아닙니다. 다시 시도해주세요.';

// API 오류를 종류별로 분류합니다. (원본 오류 문자열은 사용자에게 보여주지 않습니다)
function classifyApiError(error) {
  const msg = error instanceof Error ? error.message : String(error);
  const codeMatch = msg.match(/"code"\s*:\s*(\d{3})/) || msg.match(/got status:\s*(\d{3})/);
  const status = typeof error?.status === 'number' ? error.status : (codeMatch ? Number(codeMatch[1]) : 0);
  if (msg.includes('API key not valid') || msg.includes('API_KEY_INVALID')) return 'invalid_key';
  if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(msg)) return 'network';
  if (status === 429 || msg.includes('RESOURCE_EXHAUSTED')) return 'quota';
  if (status === 403 || msg.includes('PERMISSION_DENIED')) return 'permission';
  if (/billed users|billing/i.test(msg)) return 'billing';
  if (status === 404 || msg.includes('NOT_FOUND') || msg.includes('deprecated')) return 'not_found';
  if (status === 503 || status === 500 || msg.includes('UNAVAILABLE') || /overloaded/i.test(msg)) return 'overloaded';
  if (msg.includes('SAFETY')) return 'safety';
  return 'unknown';
}

function textErrorMessage(kind, fallback) {
  switch (kind) {
    case 'invalid_key': return "API 키가 유효하지 않습니다. 설정을 확인해주세요.";
    case 'quota': return "API 할당량을 초과했습니다. Gemini API 사용량 및 요금제를 확인해주세요.";
    case 'not_found': return `AI 모델(${GEMINI_TEXT_MODEL_NAME})을 사용할 수 없습니다. 이 API 키로 사용할 수 있는 모델인지 확인하거나 잠시 후 다시 시도해주세요.`;
    case 'overloaded': return "지금 AI 서버에 요청이 많아 응답하지 못했어요. 잠시 후 다시 시도해주세요.";
    case 'permission': return "이 API 키에는 Gemini API 사용 권한이 없습니다. Google AI Studio에서 키와 프로젝트 설정을 확인해주세요.";
    case 'billing': return "이 API 키로는 요청한 기능을 사용할 수 없습니다. 결제(요금제) 설정을 확인해주세요.";
    case 'network': return "네트워크에 연결할 수 없습니다. 인터넷 연결을 확인한 뒤 다시 시도해주세요.";
    default: return fallback;
  }
}

function imageErrorMessage(kind) {
  switch (kind) {
    case 'billing': return "이미지를 만들지 못했어요. Imagen은 결제가 등록된 API 키가 필요할 수 있어요.";
    case 'permission': return "이미지를 만들지 못했어요. 이 API 키에는 Imagen 사용 권한이 없을 수 있어요.";
    case 'quota': return "이미지를 만들지 못했어요. 이미지 생성 할당량을 초과했어요.";
    case 'invalid_key': return "이미지를 만들지 못했어요. API 키가 유효하지 않습니다.";
    case 'safety': return "이미지 생성 요청이 안전 기준에 맞지 않아 거부되었어요.";
    case 'network': return "이미지를 만들지 못했어요. 네트워크 연결을 확인해주세요.";
    default: return "이미지를 만들지 못했어요. 이야기는 계속 진행할 수 있어요.";
  }
}

function kindError(message, kind) {
  const err = new Error(message);
  err.kind = kind;
  return err;
}

export class GeminiService {
  static instance;
  ai = null;

  constructor() {
    // Initialization is now handled by the init() method.
  }

  init(apiKey) {
    if (!apiKey) {
      throw new Error("API 키가 제공되지 않았습니다.");
    }
    this.ai = new GoogleGenAI({ apiKey });
  }

  static getInstance() {
    if (!GeminiService.instance) {
      GeminiService.instance = new GeminiService();
    }
    return GeminiService.instance;
  }

  parseJsonFromText(text) {
    let jsonStr = text.trim();
    const fenceRegex = /^```(\w*)?\s*\n?(.*?)\n?\s*```$/s;
    const match = jsonStr.match(fenceRegex);
    if (match && match[2]) {
      jsonStr = match[2].trim();
    }
    try {
      return JSON.parse(jsonStr); // as GeminiResponseJson
    } catch (e) {
      console.error("JSON 파싱 실패:", e);
      throw kindError(BAD_FORMAT_MESSAGE, 'bad_format');
    }
  }
  
  async generateInitialSimulationStep(
    simulationType,
    targetAudience,
    customTopic,
    learningGoal,
    currentTurn,
    maxTurns
  ) {
    if (!this.ai) {
      throw new Error("Gemini Service가 초기화되지 않았습니다. API 키를 먼저 설정해주세요.");
    }
    const topicInstruction = customTopic 
      ? `사용자가 제공한 구체적인 주제는 "${customTopic}"입니다. 이 주제를 중심으로 시뮬레이션을 구성해주세요.`
      : `선택된 시뮬레이션 유형과 대상에 맞는 흥미로운 주제를 자유롭게 선정해주세요.`;

    const learningGoalInstruction = learningGoal
      ? `이 시뮬레이션을 통해 달성하고자 하는 주요 학습 목표는 "${learningGoal}"입니다. 이야기와 선택지가 이 목표 달성에 기여하도록 구성해주세요.`
      : `특별히 명시된 학습 목표는 없습니다. 대상 학습자에게 유익하고 흥미로운 학습 경험을 제공하는 데 중점을 둬주세요.`;

    const prompt = `
      당신은 "${targetAudience}"를 위한 "${simulationType}" 교육용 시뮬레이션 시나리오 AI 작가입니다.
      ${topicInstruction}
      ${learningGoalInstruction}
      
      중요: 이 시뮬레이션은 총 ${maxTurns}턴으로 구성됩니다. 현재는 ${currentTurn}턴입니다.
      이야기를 ${maxTurns}턴 안에 완결되도록 페이싱을 조절해주세요.

      다음 JSON 형식에 맞춰 응답을 생성해야 합니다. JSON 코드 블록 마커를 사용하지 마세요.
      {
        "story": "이야기의 시작 부분. 몰입감 있고 흥미를 유발해야 하며, 학습 목표와 관련된 상황을 제시해주세요. 스토리는 2-4문장으로 간결하게 해주세요.",
        "imagePrompt": "현재 이야기 장면에 어울리는 매우 상세하고 창의적인 이미지 생성 프롬프트입니다. 이미지의 주요 대상, 배경, 전체적인 분위기(예: 밝고 희망찬, 신비로운, 탐구적인), 그리고 대상 학습자에게 매력적일 만한 시각적 스타일(예: 아기자기한 만화 스타일, 부드러운 수채화 느낌, 현대적인 디지털 아트)을 구체적으로 명시해주세요. 프롬프트는 영어로 작성되어도 좋습니다. 예: 'A curious young student with wide eyes looking through a magnifying glass at a vibrant, glowing plant in a futuristic science lab, soft and warm lighting, detailed illustration style.' 또는 이미지가 필요하지 않다면 null 값을 주세요.",
        "choices": ["사용자가 내릴 수 있는 첫 번째 선택지 (학습 목표와 관련)", "두 번째 선택지 (다른 탐구 방향)", "세 번째 선택지 (상황에 대한 질문) (2~4개 권장)"]
      }

      주의사항:
      - 이야기는 한국어로 작성해주세요.
      - "${targetAudience}"가 쉽게 이해하고 공감할 수 있는 어투와 내용을 사용해주세요.
      - 선택지는 사용자의 능동적인 참여를 유도하고, 각 선택이 명확한 결과로 이어질 수 있도록 설계해주세요. 각 선택지는 10-15단어 내외로 간결하게 해주세요.
      - 학습에 불필요한 요소는 최대한 배제하고, 교육적 가치에 집중해주세요.
    `;

    try {
      const response = await this.ai.models.generateContent({ // GenerateContentResponse
        model: GEMINI_TEXT_MODEL_NAME,
        contents: [
          {
            role: "user",
            parts: [{ text: prompt }]
          }
        ],
        config: {
          responseMimeType: "application/json",
        }
      });
      const parsedJson = this.parseJsonFromText(response.text);
      return {
        story: parsedJson.story,
        imagePrompt: parsedJson.imagePrompt || null,
        choices: parsedJson.choices || [],
      }; // as SimulationState
    } catch (error) {
      console.error("Gemini API 초기 단계 생성 오류:", error);
      if (error?.kind === 'bad_format') throw error;
      const kind = classifyApiError(error);
      throw kindError(textErrorMessage(kind, "시뮬레이션 생성에 실패했습니다. 잠시 후 다시 시도해주세요."), kind);
    }
  }

  async generateNextSimulationStep(
    simulationType,
    targetAudience,
    history, // SimulationStep[]
    customTopic,
    currentTurn,
    maxTurns
  ) {
    if (!this.ai) {
      throw new Error("Gemini Service가 초기화되지 않았습니다. API 키를 먼저 설정해주세요.");
    }
    const previousStep = history[history.length - 1];
    const historySummary = history.map((step, index) => `${index + 1}. 이전 상황: ${step.story.substring(0,50)}... 선택: ${step.choiceMade}`).join('\n');
    const topicInfo = customTopic ? `원래 주제는 "${customTopic}"입니다.` : `원래 주제는 정해지지 않았습니다.`;
    
    const endingInstruction = currentTurn >= maxTurns 
      ? `\n중요: 현재 ${currentTurn}턴으로 마지막 턴입니다. 이야기를 의미 있게 마무리하고, choices 배열을 빈 배열 []로 반환하여 시뮬레이션을 종료해주세요.`
      : currentTurn >= maxTurns - 2
      ? `\n중요: 현재 ${currentTurn}/${maxTurns}턴입니다. 이야기가 ${maxTurns}턴에 완결되도록 클라이맥스로 향하는 전개를 해주세요.`
      : `\n현재 ${currentTurn}/${maxTurns}턴입니다. 이야기를 적절한 속도로 전개해주세요.`;

    const prompt = `
      당신은 "${targetAudience}"를 위한 "${simulationType}" 교육용 시뮬레이션 시나리오 AI 작가입니다.
      ${topicInfo}
      현재까지의 시뮬레이션 진행 요약:
      ${historySummary}

      가장 최근 이야기: "${previousStep.story}"
      사용자가 선택한 행동: "${previousStep.choiceMade}"
      ${endingInstruction}

      이 선택에 따라 다음 이야기, 새로운 선택지, 그리고 장면에 어울리는 이미지 생성 프롬프트를 JSON 형식으로 생성해주세요. JSON 코드 블록 마커는 사용하지 마세요.
      {
        "story": "사용자의 선택을 반영한 이야기의 다음 부분. 이전 이야기와 자연스럽게 이어지며, 새로운 학습 내용을 포함하거나 기존 상황을 심화시켜주세요. 스토리는 2-4문장으로 간결하게 해주세요.",
        "imagePrompt": "새로운 이야기 장면에 어울리는 매우 상세하고 창의적인 이미지 생성 프롬프트입니다. 이미지의 주요 대상, 배경, 전체적인 분위기(예: 밝고 희망찬, 신비로운, 탐구적인), 그리고 대상 학습자에게 매력적일 만한 시각적 스타일(예: 아기자기한 만화 스타일, 부드러운 수채화 느낌, 현대적인 디지털 아트)을 구체적으로 명시해주세요. 프롬프트는 영어로 작성되어도 좋습니다. 예: 'A scientist in a vibrant jungle discovering a new species of glowing mushroom, cinematic lighting, detailed fantasy art style.' 또는 이미지가 필요하지 않다면 null 값을 주세요.",
        "choices": ["새로운 선택지 1 (10-15단어 내외)", "새로운 선택지 2 (10-15단어 내외)", "새로운 선택지 3 (10-15단어 내외) (2~4개 권장, 마지막 턴이면 빈 배열 [])"]
      }

      주의사항:
      - 이야기는 한국어로 작성해주세요.
      - "${targetAudience}"가 쉽게 이해하고 공감할 수 있는 어투와 내용을 사용해주세요.
      - 선택지는 여전히 능동적인 참여를 유도해야 합니다.
      - ${currentTurn}턴이 마지막 턴(${maxTurns}턴)이면, 이야기를 완결하고 choices를 빈 배열 []로 반환해주세요.
    `;
    
    try {
      const response = await this.ai.models.generateContent({ // GenerateContentResponse
        model: GEMINI_TEXT_MODEL_NAME,
        contents: [
          {
            role: "user",
            parts: [{ text: prompt }]
          }
        ],
        config: {
          responseMimeType: "application/json",
        }
      });
      const parsedJson = this.parseJsonFromText(response.text);
      return {
        story: parsedJson.story,
        imagePrompt: parsedJson.imagePrompt || null,
        choices: parsedJson.choices || [],
      }; // as SimulationState
    } catch (error) {
      console.error("Gemini API 다음 단계 생성 오류:", error);
      if (error?.kind === 'bad_format') throw error;
      const kind = classifyApiError(error);
      throw kindError(textErrorMessage(kind, "다음 단계 생성에 실패했습니다. 잠시 후 다시 시도해주세요."), kind);
    }
  }

  async generateImage(prompt, previousImagePrompt = null) {
    if (!this.ai) {
      throw new Error("Gemini Service가 초기화되지 않았습니다. API 키를 먼저 설정해주세요.");
    }
    if (!prompt) { 
        return null; 
    }
    
    const consistencyInstruction = previousImagePrompt 
      ? `\n\nCONSISTENCY REQUIREMENTS - EXTREMELY IMPORTANT:
- Maintain the SAME art style as the previous image
- Keep the SAME characters with consistent appearance (same clothing, hair, facial features)
- Keep the SAME time period and setting (do not change historical era or location dramatically)
- Use the SAME color palette and visual aesthetic
- Ensure visual continuity - characters and environments should look like they are from the same story
- Previous scene reference: "${previousImagePrompt.substring(0, 200)}..."
- Only change what is necessary for the new scene, everything else must remain consistent`
      : `\n\nCONSISTENCY SETUP - FIRST IMAGE:
- Establish a consistent art style that will be maintained throughout
- Define character appearances that will remain consistent
- Set up a time period and setting that will be maintained
- Choose a color palette that will be used consistently`;
    
    try {
      const fullPrompt = `[ZERO TEXT IMAGE - NO WRITING OF ANY KIND] ${prompt}.

═══ ABSOLUTE TEXT PROHIBITION ═══
• ZERO text, letters, words, numbers, symbols anywhere in the image
• NO Korean (한글/한자), NO English, NO any language
• NO signs, labels, banners, posters, captions, subtitles
• NO speech bubbles, thought bubbles, dialogue boxes
• NO decorative lettering or calligraphy
• NO watermarks, titles, or any written elements
• VIOLATION: Any image containing text will be REJECTED

═══ VISUAL STYLE ═══
• Pure text-free illustration / watercolor storybook style
• Warm soft pastel colors with gentle shading
• Clear simple composition, educational friendly aesthetic
• Korean cultural context and warmth
• High quality detailed illustration
• Emotion and story conveyed ONLY through visual elements

${consistencyInstruction}

[FINAL REMINDER: ABSOLUTELY NO TEXT OR WRITING. Pure visual storytelling only.]`;
      const response = await this.ai.models.generateImages({
        model: GEMINI_IMAGE_MODEL_NAME,
        prompt: fullPrompt,
        config: { 
          numberOfImages: 1,
          aspectRatio: "1:1"
        },
      });
      
      if (response.generatedImages && response.generatedImages.length > 0) {
        const base64ImageBytes = response.generatedImages[0].image.imageBytes;
        return `data:image/jpeg;base64,${base64ImageBytes}`;
      }
      throw new Error("이미지 생성 결과가 비어있습니다.");
    } catch (error) {
      console.error("Gemini 이미지 생성 오류:", error);
      const kind = classifyApiError(error);
      throw kindError(imageErrorMessage(kind), kind);
    }
  }
}
