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
