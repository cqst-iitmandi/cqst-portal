import type { Metadata } from 'next'

import {
  GuideCode,
  GuideFigure,
  GuideNote,
  GuideSection,
  GuideSteps,
  GuideTable,
} from '@/components/guide/blocks'
import { GuidePage } from '@/components/guide/guide-page'
import { buttonVariants } from '@/components/ui/button'
import { requirePageAccess } from '@/server/auth/guard'

export const metadata: Metadata = { title: 'Jupyter notebooks' }

export default async function JupyterGuidePage() {
  const session = await requirePageAccess('/guide')

  return (
    <GuidePage
      section="/guide/server/jupyter"
      title="Jupyter notebooks"
      lede="The notebook server runs on the workstation, so the GPU and the 30 GiB of RAM do the work while your laptop only draws the page. Use the browser JupyterHub, or bind your own server to loopback and reach it through an SSH tunnel."
      roles={session.roles}
      roleLabel={session.roleLabel}
      roleNotes={{
        professor:
          'Point your group at a shared venv recipe rather than one conda copy per person. JupyterHub at http://172.18.72.31:8000 serves the shared professor account; it is not per-person isolated.',
        scholar:
          'Create the environment in your own folder, bind the server to 127.0.0.1, and shut the kernel down when you stop so the GPU is released.',
        resources:
          'Keep a shared read-only Python stack on the roadmap if disk use grows, and check that no one binds a notebook server to a public interface.',
        office:
          'Jupyter access follows from the server account; there is no separate notebook account to provision.',
      }}
    >
      <GuideSection
        id="environment"
        title="A Python environment in your home"
        description="The system Python is 3.12.3 with pip and venv available. Research packages still belong in your own environment, because a shared machine cannot afford one person’s upgrade to break another person’s run."
      >
        <GuideNote title="Browser option: JupyterHub" tone="ok">
          <p>
            Open <code>http://172.18.72.31:8000</code> and sign in as{' '}
            <code>cqst_prof</code> or <code>cqst_student</code> — the shared server
            account, not your portal email and password. It runs over the campus HTTP
            network, so treat the password as visible on the LAN. Because the login
            accounts are shared, notebooks are shared too; the private tunnel recipe below
            remains the better choice for sensitive work.
          </p>
          <p>
            <a
              href="http://172.18.72.31:8000"
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: 'primary', size: 'sm' })}
            >
              Open JupyterHub
            </a>
          </p>
        </GuideNote>
        <GuideTable
          columns={['Option', 'When to use it', 'Where it lives']}
          rows={[
            [
              'venv',
              'The default. Small, fast, built into Python, and enough for Jupyter and most packages.',
              <code key="venv">~/venvs/&lt;name&gt;</code>,
            ],
            [
              'Miniconda',
              'When you need conda-forge binaries or several Python versions side by side.',
              <code key="conda">~/miniconda3</code>,
            ],
            [
              'System Python',
              'Only for a quick script that imports nothing extra. Never pip install into it.',
              '/usr/bin/python3',
            ],
          ]}
        />

        <GuideCode label="Create a venv and add Jupyter">
          {`python3 -m venv ~/venvs/jupyter
source ~/venvs/jupyter/bin/activate
pip install --upgrade pip
pip install notebook
jupyter --version`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-600">
          Activate the environment in every new shell with{' '}
          <code>source ~/venvs/jupyter/bin/activate</code>. Do not add it to{' '}
          <code>~/.bashrc</code> on a shared account: the next person’s shell would
          silently inherit it.
        </p>

        <GuideCode label="Alternative: Miniconda, one self-contained prefix">
          {`cd ~
curl -fsSL -o miniconda.sh https://repo.anaconda.com/miniconda/Miniconda3-latest-Linux-x86_64.sh
bash miniconda.sh -b -p ~/miniconda3
export PATH=~/miniconda3/bin:$PATH
pip install notebook
jupyter --version`}
        </GuideCode>

        <GuideFigure
          src="/guide/server/jupyter/install-python-stack.png"
          width={2500}
          height={1040}
          alt="Downloading Miniconda, running an unattended install, and confirming conda 26.10.0 with 1.4 GB on disk"
          caption="The Miniconda route from the original onboarding run: a single installer, no administrator, about 1.4 GB in your own folder."
        />

        <GuideFigure
          src="/guide/server/jupyter/jupyter-version.png"
          width={2500}
          height={938}
          alt="pip install notebook followed by jupyter --version listing notebook 7.6.6, jupyterlab 4.6.7 and server 2.21.2"
          caption="Jupyter installed in the home directory. Your versions will differ; what matters is that jupyter is on PATH."
        />
      </GuideSection>

      <GuideSection
        id="start"
        title="Start the notebook server"
        description="Always bind to 127.0.0.1 and start it in the background, so it survives closing the terminal and is never reachable from the campus network."
      >
        <GuideSteps>
          <li>
            Enter the folder that should become the notebook root:
            <GuideCode>{`cd ~/<your-name>/code`}</GuideCode>
          </li>
          <li>
            Start the server in the background and write its log next to your work:
            <GuideCode>{`nohup jupyter notebook --no-browser --port=8888 --ip=127.0.0.1 > jupyter.log 2>&1 &
grep -oE 'http://127.0.0.1:8888/tree\\?token=[a-f0-9]+' jupyter.log`}</GuideCode>
          </li>
          <li>
            Note the token printed by the last command. The browser needs it on first
            open.
          </li>
        </GuideSteps>

        <GuideNote title="The token is a password" tone="danger">
          <p>
            Anyone with the full URL and a route to your tunnel is logged in as you. Do
            not paste it into chat, email, a group screenshot or a public notebook cell.
            If you need to share work, share the <code>.ipynb</code> or the result, not
            the running server.
          </p>
        </GuideNote>

        <p className="text-[12px] leading-relaxed text-ink-600">
          Port 8888 is a convention, not a reservation. If another session already holds
          it, start on <code>--port=8890</code> and tunnel 8890 on both sides.
        </p>
      </GuideSection>

      <GuideSection
        id="tunnel"
        title="Open the tunnel from your laptop"
        description="In a new terminal window on your laptop, keep this connection open for the whole session."
      >
        <GuideCode label="On your laptop">
          {`ssh -L 8888:localhost:8888 cqst_student@172.18.72.31`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-600">
          Everything your laptop sends to <code>localhost:8888</code> is forwarded to the
          server’s <code>127.0.0.1:8888</code>. Open the full URL — including the token —
          in your browser:
        </p>

        <GuideCode label="In the browser">
          {`http://localhost:8888/tree?token=<paste-the-token-here>`}
        </GuideCode>

        <p className="text-[12px] leading-relaxed text-ink-600">
          The file browser lists the folder you started the server in. Everything you
          create is written to the server, not to your laptop.
        </p>

        <GuideFigure
          src="/guide/server/jupyter/file-browser.png"
          width={2880}
          height={1800}
          alt="Jupyter file browser listing cqst_demo.ipynb and jupyter.log, served from the server over the tunnel"
          caption="The notebook file browser after opening the tunnel. The folder shown is the launch folder on the server."
        />

        <GuideFigure
          src="/guide/server/jupyter/notebook-smoke-test.png"
          width={2880}
          height={1800}
          alt="A notebook cell printing Python 3.14, host cqst, 128 CPUs and user cqst_student, then nvidia-smi reporting an RTX A1000 with 8188 MiB"
          caption="A smoke test from inside a kernel: the CPU count and the GPU name are the real values returned by the machine."
        />
      </GuideSection>

      <GuideSection
        id="gpu"
        title="GPU work inside a notebook"
        description="Install the CUDA build of your framework once, then prove that the kernel can see the card before starting a long run."
      >
        <GuideCode label="Install PyTorch with CUDA, then check the device">
          {`pip install torch --index-url https://download.pytorch.org/whl/cu124`}
        </GuideCode>

        <GuideCode label="In a notebook cell">
          {`import torch
print(torch.__version__, torch.cuda.is_available())
print(torch.cuda.get_device_name(0))`}
        </GuideCode>

        <GuideNote title="Free the GPU when you stop" tone="warn">
          <p>
            A kernel that has touched CUDA keeps VRAM allocated until it shuts down. Use{' '}
            <strong>Kernel → Shut Down</strong> when you finish, and check{' '}
            <code>nvidia-smi</code> before you leave. An idle kernel holding most of the 8
            GB blocks the card for everyone else.
          </p>
        </GuideNote>
      </GuideSection>

      <GuideSection
        id="lifecycle"
        title="Everyday lifecycle"
        description="Six commands cover starting, finding, reading and stopping a notebook server."
      >
        <GuideTable
          columns={['Task', 'Command']}
          rows={[
            [
              'Is a server already running?',
              <code key="list">jupyter notebook list</code>,
            ],
            [
              'Read your log',
              <code key="tail">tail -n 40 ~/&lt;your-name&gt;/code/jupyter.log</code>,
            ],
            [
              'Stop the server',
              <code key="stop">pkill -f &quot;jupyter-notebook&quot;</code>,
            ],
            [
              'Change the port',
              <code key="port">jupyter notebook --port=8890 --ip=127.0.0.1</code>,
            ],
            [
              'Start in another folder',
              <code key="root">cd ~/&lt;your-name&gt;/notebooks</code>,
            ],
            ['Keep it alive for days', 'Start it inside tmux instead of nohup'],
          ]}
        />

        <p className="text-[12px] leading-relaxed text-ink-600">
          A notebook server is interactive work, not a batch job. For a long training run,
          prefer a script submitted to the GPU queue and keep the notebook for
          exploration.
        </p>
      </GuideSection>

      <GuideSection
        id="errors"
        title="Jupyter troubleshooting"
        description="The browser message is rarely the real error; the log and the tunnel state usually are."
      >
        <GuideTable
          columns={['Symptom', 'Cause and fix']}
          rows={[
            [
              <code key="notfound">jupyter: command not found</code>,
              'The environment is not activated, or you are in a fresh shell. Run source ~/venvs/jupyter/bin/activate.',
            ],
            [
              'Browser: can’t reach this page',
              'The tunnel is not running, or you opened the server address instead of http://localhost:8888.',
            ],
            [
              'Invalid credentials or a token page',
              'The ?token=… part was dropped. Copy the full URL from the log again, or run jupyter notebook list.',
            ],
            [
              <code key="port">Port 8888 is already in use</code>,
              'Another session holds it. Use --port=8890 on both the server and the tunnel.',
            ],
            [
              'Address already in use after a crash',
              'An old process survived. pkill -f jupyter, then start again.',
            ],
            [
              'The kernel dies instantly',
              'Usually out of RAM. Check free -h and reduce the data loaded per cell.',
            ],
          ]}
        />
      </GuideSection>
    </GuidePage>
  )
}
