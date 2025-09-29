import { useState, useRef, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Send, Bot, User, Loader2 } from 'lucide-react';
import { showError } from '@/utils/toast';
import { cn } from '@/lib/utils';
import { useSession } from '@/contexts/SessionContext';

interface Message {
  role: 'user' | 'assistant';
  content: string;
}

interface ChatInterfaceProps {
  documentName: string | null;
}

const ChatInterface = ({ documentName }: ChatInterfaceProps) => {
  const { session } = useSession();
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const scrollAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (documentName) {
      setMessages([
        {
          role: 'assistant',
          content: `Ready to answer questions about "${documentName}". What would you like to know?`,
        },
      ]);
    } else {
      setMessages([]);
    }
  }, [documentName]);

  useEffect(() => {
    if (scrollAreaRef.current) {
      scrollAreaRef.current.scrollTo({
        top: scrollAreaRef.current.scrollHeight,
        behavior: 'smooth',
      });
    }
  }, [messages]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || !documentName) return;

    const userMessage: Message = { role: 'user', content: input };
    setMessages((prev) => [...prev, userMessage]);
    setInput('');
    setIsLoading(true);

    try {
      const { data, error } = await supabase.functions.invoke('ask-document', {
        body: JSON.stringify({ query: input, documentName }),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token ?? ''}`,
        },
      });

      if (error) throw error;

      // data should be an object with answer (edge function returns JSON)
      const answer = (data && (data as any).answer) || (data && (data as any).body) || 'No answer returned';
      const assistantMessage: Message = { role: 'assistant', content: answer };
      setMessages((prev) => [...prev, assistantMessage]);
    } catch (err: any) {
      showError(err.message || 'Failed to get an answer. Please try again.');
      setMessages((prev) => prev.slice(0, -1));
      console.error('ask-document invocation error:', err);
    } finally {
      setIsLoading(false);
    }
  };

  if (!documentName) {
    return (
      <Card className="h-full flex items-center justify-center">
        <CardContent className="text-center text-gray-500 pt-6">
          <p>Please select a document to start chatting.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="flex flex-col h-[65vh] lg:h-[70vh]">
      <CardHeader>
        <CardTitle>Chat with Document</CardTitle>
        <CardDescription>Ask questions about "{documentName}"</CardDescription>
      </CardHeader>
      <CardContent className="flex-grow flex flex-col p-0">
        <ScrollArea className="flex-grow p-4" ref={scrollAreaRef}>
          <div className="space-y-4">
            {messages.map((message, index) => (
              <div
                key={index}
                className={cn(
                  'flex items-start gap-3',
                  message.role === 'user' ? 'justify-end' : 'justify-start'
                )}
              >
                {message.role === 'assistant' && (
                  <div className="bg-primary text-primary-foreground rounded-full p-2">
                    <Bot className="h-5 w-5" />
                  </div>
                )}
                <div
                  className={cn(
                    'p-3 rounded-lg max-w-[85%]',
                    message.role === 'user'
                      ? 'bg-blue-500 text-white'
                      : 'bg-gray-100'
                  )}
                >
                  <p className="text-sm break-words">{message.content}</p>
                </div>
                 {message.role === 'user' && (
                  <div className="bg-gray-200 rounded-full p-2">
                    <User className="h-5 w-5" />
                  </div>
                )}
              </div>
            ))}
            {isLoading && (
               <div className="flex items-start gap-3 justify-start">
                  <div className="bg-primary text-primary-foreground rounded-full p-2">
                    <Bot className="h-5 w-5" />
                  </div>
                  <div className="p-3 rounded-lg bg-gray-100">
                      <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
               </div>
            )}
          </div>
        </ScrollArea>
        <div className="p-4 border-t">
          <form onSubmit={handleSubmit} className="flex gap-2">
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask a question..."
              disabled={isLoading}
            />
            <Button type="submit" disabled={isLoading || !input.trim()}>
              {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
            </Button>
          </form>
        </div>
      </CardContent>
    </Card>
  );
};

export default ChatInterface;