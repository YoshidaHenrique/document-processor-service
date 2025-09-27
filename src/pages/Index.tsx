import { MadeWithDyad } from "@/components/made-with-dyad";
import { useSession } from "@/contexts/SessionContext";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useNavigate } from "react-router-dom";
import DocumentManager from "@/components/DocumentManager";

const Index = () => {
  const { user } = useSession();
  const navigate = useNavigate();

  const handleLogout = async () => {
    const { error } = await supabase.auth.signOut();
    if (error) {
      console.error("Error signing out:", error);
    } else {
      navigate("/login");
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4 sm:p-6 lg:p-8">
      <header className="flex justify-between items-center mb-8 max-w-5xl mx-auto">
        <div>
          <h1 className="text-2xl font-bold text-gray-800">My Documents</h1>
          <p className="text-gray-500">Welcome, {user?.email}</p>
        </div>
        <Button onClick={handleLogout} variant="outline">Sign Out</Button>
      </header>
      
      <main className="max-w-5xl mx-auto">
        <DocumentManager />
      </main>

      <div className="absolute bottom-4 left-1/2 -translate-x-1/2">
        <MadeWithDyad />
      </div>
    </div>
  );
};

export default Index;