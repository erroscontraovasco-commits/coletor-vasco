import http from 'http';
import Parser from 'rss-parser';
import { GoogleGenAI, Type } from '@google/genai';
import { createClient } from '@supabase/supabase-js';
import 'dotenv/config';

const parser = new Parser({
  timeout: 12000,
  headers: {
    'User-Agent': 'Mozilla/5.0 (compatible; RadarCruzMaltinoBot/1.0)'
  }
});

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const FONTES_RSS = [
  {
    nome: 'Google News - Vasco',
    url: 'https://news.google.com/rss/search?q=%22Vasco+da+Gama%22+when:12h&hl=pt-BR&gl=BR&ceid=BR:pt-419',
    tipo: 'artigo'
  },
  {
    nome: 'Google News - Mercado Vasco',
    url: 'https://news.google.com/rss/search?q=Vasco+(contrata%C3%A7%C3%A3o+OR+refor%C3%A7o+OR+negocia+OR+BID)+when:24h&hl=pt-BR&gl=BR&ceid=BR:pt-419',
    tipo: 'artigo'
  },
  {
    nome: 'ge - Vasco',
    url: 'https://ge.globo.com/rss/ge/futebol/times/vasco/',
    tipo: 'artigo'
  },
  {
    nome: 'VascoTV (YouTube)',
    url: 'https://www.youtube.com/feeds/videos.xml?channel_id=UCZdSQNh6jIPAdvVePfnHW4w',
    tipo: 'video'
  }
];

const schemaClassificacao = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      indice: { type: Type.INTEGER },
      relevante_vasco: { type: Type.BOOLEAN },
      titulo_limpo: { type: Type.STRING },
      resumo: { type: Type.STRING },
      categoria: {
        type: Type.STRING,
        enum: [
          'Mercado da Bola',
          'Futebol Profissional',
          'Bastidores & SAF',
          'São Januário',
          'Base',
          'Feminino'
        ]
      },
      status: {
        type: Type.STRING,
        enum: ['Oficial', 'Apuração', 'Especulação']
      },
      relevancia: { type: Type.INTEGER }
    },
    required: [
      'indice',
      'relevante_vasco',
      'titulo_limpo',
      'resumo',
      'categoria',
      'status',
      'relevancia'
   async function gerarComRetry(prompt) {
  const modelos = [
    'gemini-3.5-flash-lite',
    'gemini-3.0-flash',
    'gemini-2.5-flash-lite'
  ];

  for (const modelo of modelos) {
    try {
      return await ai.models.generateContent({
        model: modelo,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: schemaClassificacao,
          temperature: 0.2
        }
      });
    } catch (err) {
      const msg = err.message || '';
      if (msg.includes('503') || msg.includes('UNAVAILABLE') || msg.includes('429') || msg.includes('404')) {
        console.log(`Modelo ${modelo} indisponível, tentando próximo...`);
        continue;
      }
      throw err;
    }
  }
  throw new Error('Todos os modelos Gemini estão temporariamente congestionados.');
}
      }
      throw err;
    }
  }
}

async function executarColeta() {
  const itensBrutos = [];

  for (const fonte of FONTES_RSS) {
    try {
      const feed = await parser.parseURL(fonte.url);
      for (const item of (feed.items || []).slice(0, 10)) {
        if (!item.link || !item.title) continue;
        let nomeFonteFinal = fonte.nome;
        let titulo = item.title.trim();

        if (fonte.nome.startsWith('Google News') && titulo.includes(' - ')) {
          const partes = titulo.split(' - ');
          nomeFonteFinal = partes.pop().trim();
          titulo = partes.join(' - ').trim();
        }

        itensBrutos.push({
          titulo_original: titulo,
          snippet: (item.contentSnippet || item.content || '').slice(0, 400),
          url_fonte: item.link.trim(),
          nome_fonte: nomeFonteFinal,
          tipo_midia: fonte.tipo,
          publicado_em: item.isoDate ? new Date(item.isoDate).toISOString() : new Date().toISOString()
        });
      }
    } catch (e) {
      console.error(`Erro RSS (${fonte.nome}):`, e.message);
    }
  }

  const mapaUnico = new Map();
  itensBrutos.forEach((i) => !mapaUnico.has(i.url_fonte) && mapaUnico.set(i.url_fonte, i));
  const loteUnico = Array.from(mapaUnico.values());
  if (loteUnico.length === 0) return { salvas: 0, msg: 'Nenhum item encontrado nos feeds.' };

  const { data: existentes } = await supabase
    .from('noticias')
    .select('url_fonte')
    .in('url_fonte', loteUnico.map((i) => i.url_fonte));

  const urlsExistentes = new Set((existentes || []).map((e) => e.url_fonte));
  const novos = loteUnico.filter((i) => !urlsExistentes.has(i.url_fonte)).slice(0, 15);

  if (novos.length === 0) return { salvas: 0, msg: 'Nenhuma notícia inédita nesta rodada.' };

  const prompt = `Você é editor-chefe de um portal do CR Vasco da Gama. Descarte itens que não sejam sobre o Vasco e classifique os relevantes sem clickbait (resumo em 2 frases objetivas):\n${JSON.stringify(
    novos.map((item, idx) => ({
      indice: idx,
      fonte: item.nome_fonte,
      titulo: item.titulo_original,
      trecho: item.snippet
    }))
  )}`;

  const response = await gerarComRetry(prompt, 3);

  const classificacoes = JSON.parse(response.text);
  const paraSalvar = classificacoes
    .filter((c) => c.relevante_vasco && novos[c.indice])
    .map((c) => ({
      titulo_original: novos[c.indice].titulo_original,
      titulo_limpo: c.titulo_limpo,
      resumo: c.resumo,
      url_fonte: novos[c.indice].url_fonte,
      nome_fonte: novos[c.indice].nome_fonte,
      tipo_midia: novos[c.indice].tipo_midia,
      categoria: c.categoria,
      status: c.status,
      relevancia: c.relevancia,
      publicado_em: novos[c.indice].publicado_em
    }));

  if (paraSalvar.length > 0) {
    const { error } = await supabase
      .from('noticias')
      .upsert(paraSalvar, { onConflict: 'url_fonte' });
    if (error) throw new Error(error.message);
  }

  return { salvas: paraSalvar.length, msg: 'Coleta concluída com sucesso.' };
}

const PORT = process.env.PORT || 3000;
const TOKEN_SECRETO = process.env.CRON_SECRET || 'vasco1898';

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/executar') {
    if (url.searchParams.get('token') !== TOKEN_SECRETO) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ erro: 'Token inválido' }));
    }

    try {
      const resultado = await executarColeta();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(resultado));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ erro: err.message }));
    }
  }

  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Coletor Radar Cruzmaltino ativo.');
});

server.listen(PORT, () => console.log(`Servidor rodando na porta ${PORT}`));
